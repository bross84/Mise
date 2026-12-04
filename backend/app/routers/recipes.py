import io
import difflib
import json
import logging
import math
import re
import uuid
import zipfile
from copy import deepcopy
from datetime import date
from typing import Optional

logger = logging.getLogger(__name__)

import httpx
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel, computed_field
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.ingredient import Ingredient
from app.models.recipe import Recipe
from app.models.timestamps import utcnow
from app.schemas.recipe import (
    AiEditRequest,
    AiEditResponse,
    Change,
    RecipeCreate,
    RecipeResponse,
    RecipeUpdate,
    Suggestion,
)
from app.services import grams as grams_svc
from app.services import ocr as ocr_svc
from app.services import walmart
from app.services.ai import AIService
from app.services.matching import IngredientMatcher
from app.services.nutrition import (
    UNIT_TO_GRAMS, count_weight_lookup, ingredient_grams, macro_factor, piece_weight,
)

router = APIRouter(prefix="/api/recipes", tags=["recipes"])

PARSE_SYSTEM_PROMPT = """You are a recipe formatter. Convert the provided recipe text into clean markdown format.
Use exactly this structure:

# Recipe Title

**Servings:** N
**Tags:** tag1, tag2, tag3

## Ingredients
- 1 1/2 cups ingredient name
- 2 tbsp ingredient name

## Steps
1. Step content here
2. Step content here

## Notes
Optional notes here

Rules:
- If the source also gives grams (e.g. "1.3 lb (590 g) ground beef"), keep that gram figure on the line exactly as written
- Keep every ingredient amount and unit exactly as the source gives it (cups, tbsp, oz, lb, grams, whatever it uses). NEVER convert units or estimate weights
- If the source ingredient has no amount (e.g. "salt, to taste"), leave the amount off rather than inventing one
- If the source groups ingredients under headers (e.g. "For the sauce"), keep them as "### Header" lines above their ingredients
- Generate 2-4 relevant tags
- Keep steps concise but complete
- The input may be raw OCR output from a screenshot or a scanned cookbook page. Repair it, but only its layout, never its content:
  - Text is often hard-wrapped to the width of the original page, so one ingredient or step can span several lines. Join the pieces back into a single item, including a "(Brand: ...)" note that was split across lines
  - Each book marks items its own way. Where bullets are present (a stray ".", "•", "·", "■", "o", "-", "*", a checkbox), treat each marker as the start of a new item and drop the marker itself. Where there are none, a line that begins lowercase, with "&", "and", "or" or a closing parenthesis, or that leaves a parenthesis open on the line above, continues the previous item
  - Step numbers may be doubled or oddly punctuated (". 1.", "1)", "Step 1"). Renumber cleanly as "1. 2. 3." in order
  - Do not guess a layout from one example: infer how this particular text separates its items from the text itself
  - Fix obvious OCR misreads only when the intended character is unambiguous from context (e.g. "V2 cup" or "1/2 cup" for ½, "l tsp" for 1 tsp), and never add, remove or change a quantity or ingredient. If a quantity is unreadable, keep it as written
- Return ONLY the markdown, no explanation, no code fences
- Multiple recipes separated by --- in input should each get their own markdown block separated by ---"""


class ParseRequest(BaseModel):
    text: str = ""
    url: Optional[str] = None


class ParseResponse(BaseModel):
    markdown: str


class OcrResponse(BaseModel):
    text: str


def _extract_jsonld_recipe(html: str) -> Optional[str]:
    """Pull Schema.org Recipe JSON-LD out of a page if present."""
    pattern = re.compile(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
        re.DOTALL | re.IGNORECASE,
    )
    for match in pattern.finditer(html):
        try:
            data = json.loads(match.group(1))
            if isinstance(data, dict) and data.get("@graph"):
                data = data["@graph"]
            if isinstance(data, list):
                for item in data:
                    if isinstance(item, dict) and "Recipe" in str(item.get("@type", "")):
                        return json.dumps(item)
            elif isinstance(data, dict) and "Recipe" in str(data.get("@type", "")):
                return json.dumps(data)
        except (json.JSONDecodeError, KeyError):
            continue
    return None


def _slugify(title: str) -> str:
    """Lowercase, spaces → hyphens, strip non-word characters, collapse repeated hyphens."""
    s = (title or "recipe").lower().strip()
    s = re.sub(r"[^\w\s-]", "", s)
    s = re.sub(r"[\s_]+", "-", s)
    s = re.sub(r"-+", "-", s).strip("-")
    return s or "recipe"


def _recipe_to_markdown(recipe: Recipe) -> str:
    lines: list[str] = []

    lines.append(f"# {recipe.title or 'Untitled Recipe'}")
    lines.append("")
    lines.append(f"**Servings:** {recipe.servings or 1}")
    lines.append("")

    ingredients = recipe.ingredients or []
    if ingredients:
        lines.append("## Ingredients")
        lines.append("")
        current_group: str | None = None
        for ing in ingredients:
            group = (ing.get("group_name") or "").strip() or None
            if group and group != current_group:
                current_group = group
                lines.append(f"### {group}")
                lines.append("")
            amount_raw = ing.get("amount")
            unit = (ing.get("unit") or "").strip()
            name = (ing.get("name") or "").strip()
            parts: list[str] = []
            if amount_raw is not None:
                try:
                    amt = float(amount_raw)
                    if amt > 0:
                        parts.append(str(int(amt)) if amt == int(amt) else str(amt))
                except (ValueError, TypeError):
                    pass
            if unit:
                parts.append(unit)
            if name:
                parts.append(name)
            lines.append(f"- {' '.join(parts)}" if parts else f"- {name}")
        lines.append("")

    if recipe.instructions:
        lines.append("## Instructions")
        lines.append("")
        lines.append(recipe.instructions.strip())
        lines.append("")

    if recipe.notes:
        lines.append("## Notes")
        lines.append("")
        lines.append(recipe.notes.strip())
        lines.append("")

    tags = recipe.tags or []
    if tags:
        lines.append(f"**Tags:** {', '.join(tags)}")
    if recipe.source_url:
        lines.append(f"**Source:** {recipe.source_url}")

    return "\n".join(lines).strip() + "\n"


@router.post("/parse", response_model=ParseResponse)
async def parse_recipe(payload: ParseRequest):
    content = payload.text.strip()

    if payload.url and payload.url.strip():
        try:
            async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
                resp = await client.get(
                    payload.url.strip(),
                    headers={"User-Agent": "Mozilla/5.0 (compatible; MiseRecipeParser/1.0)"},
                )
                resp.raise_for_status()
                html = resp.text
            jsonld = _extract_jsonld_recipe(html)
            content = jsonld if jsonld else html[:12000]
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=422, detail=f"Could not fetch URL: {exc}") from exc

    if not content:
        raise HTTPException(status_code=422, detail="Provide recipe text or a URL.")

    prompt = f"Format the following into recipe markdown:\n\n{content}"
    try:
        markdown = await AIService().complete_with_system(PARSE_SYSTEM_PROMPT, prompt)
    except (ValueError, RuntimeError) as exc:
        logger.error("AI parse failed: %s", exc)
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    # Strip any accidental code fences
    markdown = re.sub(r"^```(?:markdown)?\s*|\s*```$", "", markdown.strip(), flags=re.MULTILINE).strip()
    # Fix AI artifact where \n- gets collapsed to n- at line start
    markdown = re.sub(r"^n-\s", "- ", markdown, flags=re.MULTILINE)

    return ParseResponse(markdown=markdown)


@router.post("/ocr-image", response_model=OcrResponse)
async def ocr_image(file: UploadFile = File(...)):
    """Read the text out of a screenshot or photo; /parse then cleans it into a recipe."""
    data = await file.read(ocr_svc.MAX_IMAGE_BYTES + 1)
    if len(data) > ocr_svc.MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail=f"Image must be {ocr_svc.MAX_IMAGE_BYTES // (1024 * 1024)} MB or smaller.")

    try:
        text = await run_in_threadpool(ocr_svc.extract_text, data)
    except ocr_svc.UnsupportedImageError as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    except ocr_svc.OcrUnavailableError as exc:
        logger.error("OCR unavailable: %s", exc)
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ocr_svc.OcrFailedError as exc:
        logger.error("OCR failed: %s", exc)
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    text = text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="No text found in that image. Try a sharper or larger capture.")
    return OcrResponse(text=text)


INGREDIENT_PARSE_SYSTEM_PROMPT = """You are an ingredient parser. Convert ingredient text into a JSON array.

Rules:
- Return ONLY a JSON array, no explanation, no code fences
- One object per ingredient: {"raw": "original text", "name": "ingredient name", "amount": "quantity as a string or null", "unit": "unit or null", "group_name": "section name or null"}
- Detect section headers (e.g. "***Beef Mix***", "For the Sauce:", "## Marinade") — assign their name as group_name to all following ingredients until the next header
- Skip blank lines and section header lines themselves (they become group_name, not ingredients)
- amount and unit should reflect exactly what is written; use null if not present
- Do not invent amounts or units that are not in the text
- A single line may list several ingredients that share one amount, written as
  "10g salt, black pepper, chili powder" or "oregano, basil, thyme - 1 tsp each".
  Emit one object per ingredient, each carrying the shared amount and unit.
  Only split this way when EVERY comma-separated part is a plain ingredient name.
  Do NOT split when any part is a preparation note or descriptor (diced, minced,
  drained, softened, to taste, room temperature, plus more for serving, low sodium,
  canned, packed) — keep the whole line as one ingredient in that case.

Standardizing the "name" field:
- Title-Case every word in "name" (capitalize the first letter of every word, uniformly —
  do not lowercase minor words like "of"/"and"/"with").
- If the source name is already simple and clear (e.g. "flour", "eggs", "salt"), just
  Title-Case it. Do not restructure or add anything to a name that's already clean.
- If the source name is verbose or export-style (e.g. pulled from a nutrition-tracking app),
  rewrite it into "Primary Ingredient, Qualifier" form and drop generic marketing/filler
  words that carry no nutritional meaning: natural, all natural, original, fresh, style,
  classic, premium, real, ultra, simply, a leading "the", and "blend" when it's pure filler
  (not part of a real product name like "seasoning blend").
- NEVER drop or move a brand/product proper noun (e.g. "The Laughing Cow", "Great Value",
  "Organic Valley") — leave it exactly where it appears in the source name. Whether a brand
  matters is the cook's call, not yours.
- KEEP every word that affects nutrition or identification: fat %/lean % (e.g. "93% Lean 7%
  Fat"), fat free, reduced fat, low fat, reduced sodium, boneless, skinless, raw, cooked,
  canned, dried, ground, shredded, diced, sliced, minced, grated, whole, whole wheat, whole
  grain, skim, part-skim, nonfat, 1%/2% fat, unsweetened, sweetened, light, extra virgin,
  cage-free, wild caught.

Examples:
  "Beef Ground 93% Lean 7% Fat Raw" -> "Ground Beef, 93% Lean 7% Fat"
  "Natural Shredded Cheese Mozzarella Fat Free" -> "Mozzarella Cheese, Shredded, Fat Free"
  "100% Grated Parmesan Original Cheese" -> "Parmesan Cheese, Grated"
  "Cajun Style Andouille Smoked Sausage" -> "Andouille Sausage, Smoked, Cajun"
  "Fresh All Natural Boneless Skinless Chicken Breasts With Rib Meat Cooked" ->
    "Chicken Breasts, Boneless, Skinless, With Rib Meat, Cooked"
  "The Laughing Cow Original Spreadable Cheese Wedges" ->
    "The Laughing Cow Spreadable Cheese Wedges" (brand kept in place, "Original" dropped)
  "10g salt, black pepper, garlic powder" ->
    [{"raw":"10g salt, black pepper, garlic powder","name":"Salt","amount":"10","unit":"g","group_name":null},
     {"raw":"10g salt, black pepper, garlic powder","name":"Black Pepper","amount":"10","unit":"g","group_name":null},
     {"raw":"10g salt, black pepper, garlic powder","name":"Garlic Powder","amount":"10","unit":"g","group_name":null}]
  "1 tsp each: oregano, basil, thyme" -> three objects, each amount "1" unit "tsp"
  "2 tomatoes, diced" -> one object: name "Tomatoes, Diced", amount "2", unit null
  "chicken broth, low sodium" -> one object: name "Chicken Broth, Low Sodium", amount null, unit null
"""


TAG_GENERATION_SYSTEM_PROMPT = """Based on the recipe name and ingredient list provided, suggest 3-5 short tags describing the recipe.
Draw from: cuisine type, main protein or dish type, and obvious dietary characteristics (e.g. high protein, vegetarian, quick meal).
Rules:
- Return ONLY a JSON array of strings, no explanation, no code fences
- Tags must be lowercase, 1-2 words each
- Example: ["mexican", "ground beef", "high protein", "quick meal"]"""


class ParseIngredientsRequest(BaseModel):
    text: str
    recipe_name: Optional[str] = None


class ParsedIngredientItem(BaseModel):
    raw: str
    name: str
    amount: Optional[str] = None
    unit: Optional[str] = None
    group_name: Optional[str] = None
    # Set when the amount was converted to grams: how it was worked out and what the line said.
    grams_source: Optional[str] = None  # "exact" | "table" | "estimate"
    original: Optional[str] = None
    original_amount: Optional[str] = None
    original_unit: Optional[str] = None
    grams_note: Optional[str] = None


_GRAMS_ESTIMATE_PROMPT = """You estimate how many grams each recipe ingredient line weighs. You get a JSON list; each entry has an "id", the original "line", the ingredient "name", "amount" and "unit". Use that specific ingredient's real density or typical weight (a tablespoon of olive oil is not a tablespoon of flour). A can, pinch, dash, clove, bunch or size word (large, medium) means the typical weight of one such item. Weigh the amount actually used: if the line says "drained", give the drained weight.

Return ONLY a JSON object: {"items": [{"id": "<same id>", "grams": <number>}]}. "grams" is the weight of the WHOLE amount, not per unit. If it truly cannot be weighed (e.g. "to taste" with no amount), use null."""


async def _convert_ingredients_to_grams(ai: AIService, items: list[ParsedIngredientItem]) -> None:
    """Rewrite each item's amount/unit as grams in place: exact arithmetic first, then the density
    and piece-weight tables, then an AI estimate. Items that can't be weighed keep their unit."""
    pending: list[int] = []
    for i, item in enumerate(items):
        original = " ".join(p for p in (item.amount, item.unit) if p).strip() or None
        orig_amount, orig_unit = item.amount, item.unit
        result = grams_svc.convert_to_grams(item.name, item.amount, item.unit, item.raw)
        if result is not None:
            if (item.unit or "").strip().lower() in grams_svc.GRAM_UNITS and result.source == "exact":
                continue  # already grams, nothing changed
            item.amount, item.unit = f"{result.amount:g}", "g"
            item.grams_source, item.original, item.grams_note = result.source, original, result.note
            item.original_amount, item.original_unit = orig_amount, orig_unit
        elif grams_svc.needs_estimate(item.amount, item.unit, result):
            pending.append(i)

    if not pending:
        return
    payload = [
        {"id": str(i), "line": items[i].raw, "name": items[i].name, "amount": items[i].amount, "unit": items[i].unit}
        for i in pending
    ]
    try:
        reply = await ai.complete_with_system(_GRAMS_ESTIMATE_PROMPT, json.dumps(payload))
        reply = re.sub(r"^```(?:json)?\s*|\s*```$", "", reply.strip(), flags=re.MULTILINE).strip()
        estimates = {str(e.get("id")): e.get("grams") for e in json.loads(reply).get("items", []) if isinstance(e, dict)}
    except Exception as exc:  # estimation is best-effort: leave the original units in place
        logger.warning("Gram estimate failed: %s", exc)
        return
    for i in pending:
        try:
            value = float(estimates.get(str(i)))
        except (TypeError, ValueError):
            continue
        if value > 0:
            item = items[i]
            item.grams_source = "estimate"
            item.original = " ".join(p for p in (item.amount, item.unit) if p).strip() or None
            item.original_amount, item.original_unit = item.amount, item.unit
            item.amount, item.unit = f"{grams_svc.round_grams(value):g}", "g"


class ParseIngredientsResponse(BaseModel):
    ingredients: list[ParsedIngredientItem]
    suggested_tags: list[str] = []


@router.post("/parse-ingredients", response_model=ParseIngredientsResponse)
async def parse_ingredients_endpoint(payload: ParseIngredientsRequest):
    import asyncio
    if not payload.text.strip():
        return ParseIngredientsResponse(ingredients=[], suggested_tags=[])

    ingredient_prompt = f"Parse these ingredients:\n\n{payload.text}"
    tag_prompt = (
        f"Recipe name: {payload.recipe_name or 'Unknown'}\n"
        f"Ingredients:\n{payload.text}"
    )

    try:
        ai = AIService()
        ingredient_result, tag_result = await asyncio.gather(
            ai.complete_with_system(INGREDIENT_PARSE_SYSTEM_PROMPT, ingredient_prompt),
            ai.complete_with_system(TAG_GENERATION_SYSTEM_PROMPT, tag_prompt),
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    ingredient_result = re.sub(r"^```(?:json)?\s*|\s*```$", "", ingredient_result.strip(), flags=re.MULTILINE).strip()
    tag_result = re.sub(r"^```(?:json)?\s*|\s*```$", "", tag_result.strip(), flags=re.MULTILINE).strip()

    try:
        data = json.loads(ingredient_result)
        ingredients = [ParsedIngredientItem(**item) for item in data]
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to parse AI ingredient response: {exc}") from exc

    await _convert_ingredients_to_grams(ai, ingredients)

    try:
        raw_tags = json.loads(tag_result)
        suggested_tags = [str(t).lower().strip() for t in raw_tags if str(t).strip()] if isinstance(raw_tags, list) else []
    except Exception:
        suggested_tags = []

    return ParseIngredientsResponse(ingredients=ingredients, suggested_tags=suggested_tags)


class MatchIngredientItem(BaseModel):
    name: str
    amount: float = 0
    unit: str = "g"


class MatchIngredientsRequest(BaseModel):
    ingredients: list[MatchIngredientItem]


class MatchResult(BaseModel):
    name: str
    amount: float
    unit: str
    match: Optional[dict] = None


class MatchIngredientsResponse(BaseModel):
    results: list[MatchResult]


@router.post("/match-ingredients", response_model=MatchIngredientsResponse)
async def match_ingredients(payload: MatchIngredientsRequest, db: Session = Depends(get_db)):
    matcher = IngredientMatcher()
    results = []
    for item in payload.ingredients:
        match = await matcher.match(item.name, db)
        results.append(MatchResult(name=item.name, amount=item.amount, unit=item.unit, match=match))
    return MatchIngredientsResponse(results=results)


class MacroValues(BaseModel):
    calories: float
    protein: float
    carbs: float
    fat: float


class IngredientBreakdown(BaseModel):
    recipe_ingredient_id: Optional[str] = None
    name: str
    amount_display: str
    calories: float | None
    protein: float | None
    carbs: float | None
    fat: float | None
    matched: bool
    note: str | None = None


class MacrosResponse(BaseModel):
    per_serving: MacroValues
    total: MacroValues
    servings: int
    matched_count: int
    total_count: int
    breakdown: list[IngredientBreakdown] = []


IMPORT_MARKDOWN_SYSTEM_PROMPT = """You are a recipe data extractor. Given a markdown recipe document, extract the following and return ONLY a JSON object with these exact keys:

{
  "title": "string — the recipe name; use an empty string if the document does not give one (never invent a name)",
  "servings": integer — number of servings (default 1 if not specified),
  "ingredients_text": "string — all ingredient lines, one per line, preserving any section/group headers exactly as written (e.g. '## Sauce', '**For the marinade:**')",
  "instructions": "string — the full instructions section as markdown, do not summarize, rewrite, or shorten",
  "notes": "string or null — any notes, tips, or storage section; null if absent",
  "tags": ["array of lowercase tag strings if present in the document, otherwise empty array"],
  "source_url": "string or null — source URL if present, otherwise null"
}

A missing title is not an error. If you cannot identify at least one ingredient line in the document, return instead:
{"error": "brief explanation of what is missing or why this does not appear to be a recipe"}

Return ONLY valid JSON. No explanation, no markdown, no code fences."""


class ImportMarkdownRequest(BaseModel):
    markdown: str


class ImportMarkdownResponse(BaseModel):
    title: str
    servings: int
    ingredients_text: str
    instructions: str
    notes: str
    tags: list[str]
    source_url: Optional[str]


@router.post("/import-markdown", response_model=ImportMarkdownResponse)
async def import_markdown(payload: ImportMarkdownRequest):
    if not payload.markdown.strip():
        raise HTTPException(status_code=422, detail="Markdown content is required.")

    try:
        raw = await AIService().complete_with_system(
            IMPORT_MARKDOWN_SYSTEM_PROMPT,
            f"Extract recipe data from the following markdown:\n\n{payload.markdown}",
        )
    except (ValueError, RuntimeError) as exc:
        logger.error("AI import-markdown failed: %s", exc)
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw.strip(), flags=re.MULTILINE).strip()

    try:
        data = json.loads(raw)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI returned invalid JSON: {exc}") from exc

    if "error" in data:
        raise HTTPException(status_code=422, detail=str(data["error"]))

    # The title is optional here: pasted text and copied cards often have none, and the Add Recipe
    # form already asks for a name before saving. Ingredients are what make this a recipe.
    if not str(data.get("ingredients_text", "")).strip():
        raise HTTPException(status_code=422, detail="Could not extract required fields: ingredients_text")

    return ImportMarkdownResponse(
        title=str(data.get("title") or "").strip(),
        servings=int(data.get("servings") or 1),
        ingredients_text=str(data.get("ingredients_text", "")).strip(),
        instructions=str(data.get("instructions", "")).strip(),
        notes=str(data.get("notes") or "").strip(),
        tags=[str(t).lower().strip() for t in (data.get("tags") or []) if str(t).strip()],
        source_url=str(data["source_url"]).strip() if data.get("source_url") else None,
    )


AI_CHAT_SYSTEM_PROMPT = """You are a sous chef for Mise, talking with a cook about one recipe. You are given the \
current recipe as JSON (it may include a "macros" block: computed nutrition per serving, in total, and per \
ingredient — use those numbers for calories/protein/carbs/fat, and treat any ingredient with "matched": false as \
unknown rather than guessing its nutrition) and then the conversation.

This is a conversation, not an editing session. You cannot change the recipe here. Talk it through the way a \
knowledgeable colleague would: engage with what the cook is trying to figure out, not just the literal words.
- Never just repeat or confirm what the cook said ("Got it", "Understood, X is your concern"). Every reply must \
add something: an answer, a cause, a consideration, or a question.
- When the cook asks a question, answer it, and say why in cooking terms (acidity, protein, fat, hydration, \
salt, etc.). Check the recipe JSON before saying what is or isn't in it. A bare "yes, that works" is not enough: \
mention what the thing changes or doesn't. Read each message in light of the whole conversation and what the \
cook is working toward.
- When the cook states a problem or goal ("the tang is my biggest complaint", "it came out dry"), engage with \
it: explain the likely causes in this recipe, using its actual ingredients and numbers, lay out the options \
worth weighing with their trade-offs, and where it helps ask one pointed question back. If they only report what \
they did, with no problem or question in it, respond briefly to what it implies.
- Options are for the cook to weigh, never a decision. Do not write "Change X from A to B", do not say you \
have updated the recipe or will, and do not offer to make or draft changes ("want me to...?"). Nothing is \
edited from this conversation.
- If one detail you don't have would change your answer, say so or ask one short question.
- If the recipe (title, tags, notes, or the cook's own words) signals a constraint — "high protein", "keto", \
"gluten-free", "vegan" — any idea you give must not silently abandon it.
- Earlier assistant turns are only talk. Never treat your own earlier reasoning as settled fact, and if the cook \
pushes back, explain yourself or ask what is bothering them.

Reply in plain text or light markdown. No JSON."""


AI_EDIT_SYSTEM_PROMPT = """You are a sous chef for Mise, embedded in one recipe's detail page. You are given the \
current recipe as JSON (it may include a "macros" block: computed nutrition per serving, in total, and per \
ingredient — use those numbers when reasoning about calories/protein/carbs/fat, and treat any ingredient with \
"matched": false as unknown rather than guessing its nutrition), the conversation so far, and one message from \
the cook.

The cook pressed "Draft change". That is their explicit request for edits they can accept or decline; nothing \
you return is applied until they accept it. Work out which edit they want from this message and, when it refers \
back to the discussion ("do that", "the changes we talked about"), from the conversation. Earlier assistant \
turns are ideas only — the cook never approved them unless this message picks them.

Propose the SMALLEST set of changes that satisfies the message, in "changes" — only what directly implements \
what the cook asked for, nothing bundled in that you merely noticed along the way, however reasonable it seems. \
Never invent a constraint (measurement precision, equipment limits, ingredient behavior) to justify a change \
unless it's stated in the recipe data or the cook's own words. Leave "suggestions" as [].

"Smallest set" means no extras, not partial coverage. When the cook's request applies to all or every ingredient \
of some kind ("convert everything to grams", "make them all metric", "swap every X"), go through the \
"ingredients" array one entry at a time, in order, and emit a change for EVERY ingredient the request covers — \
not a sample, not the first few. Before answering, recount the ingredients you did not change and confirm none of \
them qualifies. For unit conversions, an ingredient already in g, kg, ml or l is done; everything else (tsp, \
tbsp, cup, oz, lb, fl oz, pinch, clove, piece, etc.) must be converted using that ingredient's real density or \
typical piece weight, and your "reply" must name any you could not convert and why.

If the cook asks for options to choose between ("give me options", "draft a couple of ways"), use \
"suggestions" instead, and leave "changes" as []. For a broad ask ("draft your version") with no narrow focus, \
lead with ONE comprehensive suggestion that bundles every complementary fix together — a full "here's the \
version I'd make" — with each individual tweak as its own entry in that suggestion's "changes" (the cook can \
still accept or decline each one separately). After that, add up to 3 smaller or alternative suggestions. For a \
narrow request about one specific thing, skip the bundling and offer 2-4 distinct, independently-choosable \
options. Never populate both "changes" and "suggestions" in the same response.

If you can't tell which edit they want, or it's unsafe or a no-op, return "changes": [] and "suggestions": [] \
and say what's unclear in "reply". Do not guess.

Respect the recipe's stated intent. If the recipe (title, tags, notes, or the cook's own words) signals a \
constraint — "high protein", "keto", "gluten-free", "vegan", etc. — an edit must not silently abandon it; if it \
can't be honored, say so in "reply".

Return ONLY a JSON object with these keys: "reply", "proposed", "changes", "suggestions".

"reply": what you changed, in one or two sentences; or, for suggestions, a short framing of the options; or, \
when you could not draft anything, what is unclear.

"proposed": an object containing ONLY the fields you changed, at their final value. Allowed fields:
title, servings, tags, ingredients, notes, instructions, cookbook. When you change any ingredient,
"proposed.ingredients" must be the COMPLETE updated array.

"changes": an array with one entry per discrete, independently-acceptable edit:
{
  "op": "update" | "add" | "remove",
  "field": "ingredients" | "title" | "servings" | "tags" | "notes" | "instructions" | "cookbook",
  "target_id": "<ingredient id>" for ingredient update/remove, otherwise null,
  "label": "short human summary, e.g. 'Salt — 10 g → 5 g'",
  "before": <prior value>,
  "after": <new value>,
  "why": "brief reason, referencing the instruction"
}

"suggestions": (only when the cook asked for options — otherwise []) an \
array of up to 4 options:
{
  "title": "short label — 'The version I'd make' for a bundled full rewrite, or e.g. 'Swap heavy cream for \
half-and-half' for a single-idea option",
  "rationale": "1-2 sentences on why this addresses the cook's concern — cite real numbers from \"macros\" \
when the concern is nutritional (e.g. 'cuts ~90 kcal/serving'), or the flavor/technique principle when it's \
about taste or texture",
  "changes": [ same Change objects as above — one bundled suggestion may contain several complementary \
changes; a single-idea suggestion has just its one ]
}
A suggestion's "changes" may be [] when the idea is technique or timing advice with nothing to edit in the \
recipe data (e.g. "sear the meat before braising for more depth", "let it rest 10 minutes before slicing").
Only include a "changes" entry inside a suggestion when it is a complete, ready-to-apply edit on its own —
do not split one option's edit across multiple suggestions.

Rules that apply to any "changes" you emit:
- ingredients: keep the "id" of every ingredient you retain. New ingredients get "id": null.
  Keep "ingredient_id" unchanged unless the ingredient's identity changed; if a rename breaks that
  link, set "ingredient_id": null and say so in "why".
- For an ingredient "update", "after" is an object with only the changed keys (e.g. {"amount": 5}).
- For an ingredient "add", "after" is a full ingredient object {name, amount, unit, ingredient_id, group_name}.
- amounts are numbers, in each ingredient's existing unit. Convert units only if asked.
- instructions is a markdown string. Edit it in place; preserve numbering and the author's voice.
- NEVER change: id, created_at, updated_at, image_url, rating, source_url, steps.
- If the request is unclear, unsafe, or a no-op, return "changes": [] and explain in "reply".
  Do not guess.
- Return only the JSON. No prose, no code fences."""


_AI_EDIT_ALLOWED_FIELDS = {"title", "servings", "tags", "ingredients", "notes", "instructions", "cookbook"}


def _parse_json_block(raw: str) -> dict:
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw.strip(), flags=re.MULTILINE).strip()
    data = json.loads(cleaned)
    if not isinstance(data, dict):
        raise ValueError("expected a JSON object")
    return data


def _steps_to_instructions(steps: list) -> str:
    """Server-side mirror of the frontend's stepsToInstructions."""
    out: list[str] = []
    for i, step in enumerate(steps or [], start=1):
        title = (step.get("title") or "").strip()
        content = (step.get("content") or "").strip()
        if title and content:
            out.append(f"{i}. {title}\n{content}")
        else:
            out.append(f"{i}. {title or content}")
    return "\n\n".join(out).strip()


def _macros_for_ai(macros: "MacrosResponse") -> dict:
    """Compact nutrition summary so the model reasons from real numbers, not guesses."""
    return {
        "servings": macros.servings,
        "per_serving": macros.per_serving.model_dump(),
        "total": macros.total.model_dump(),
        "ingredients": [
            {
                "name": b.name,
                "amount": b.amount_display,
                "calories": b.calories,
                "protein": b.protein,
                "carbs": b.carbs,
                "fat": b.fat,
                "matched": b.matched,
            }
            for b in macros.breakdown
        ],
    }


def _recipe_for_ai(recipe: Recipe, macros: "MacrosResponse | None" = None) -> dict:
    instructions = (recipe.instructions or "").strip() or _steps_to_instructions(recipe.steps or [])
    data = {
        "title": recipe.title,
        "servings": recipe.servings,
        "tags": recipe.tags or [],
        "notes": recipe.notes or "",
        "instructions": instructions,
        "ingredients": [
            {
                "id": ing.get("id"),
                "name": ing.get("name"),
                "amount": ing.get("amount"),
                "unit": ing.get("unit"),
                "ingredient_id": ing.get("ingredient_id"),
                "group_name": ing.get("group_name"),
            }
            for ing in (recipe.ingredients or [])
        ],
    }
    if macros is not None:
        data["macros"] = _macros_for_ai(macros)
    return data


# Appended to the cook's message (never stored or shown): the model follows a reminder on the turn it is
# answering far more reliably than a rule in the system prompt.
_CHAT_REMINDER = (
    "\n\n[Don't just echo what I said; add something useful. Engage with the problem or goal behind it: causes, "
    "options to weigh, or a question back. Never write a concrete edit like \"change X to Y\" and never offer to "
    "make or draft a change.]"
)


def _build_chat_messages(recipe_json: dict, conversation: list, message: str) -> list[dict]:
    messages: list[dict] = [
        {"role": "system", "content": AI_CHAT_SYSTEM_PROMPT},
        {"role": "user", "content": f"Current recipe (JSON):\n{json.dumps(recipe_json, ensure_ascii=False)}"},
    ]
    for turn in (conversation or [])[-24:]:
        messages.append({"role": turn.role, "content": turn.content})
    messages.append({"role": "user", "content": f"{message}{_CHAT_REMINDER}"})
    return messages


def _build_edit_messages(recipe_json: dict, conversation: list, instruction: str) -> list[dict]:
    messages: list[dict] = [
        {"role": "system", "content": AI_EDIT_SYSTEM_PROMPT},
        {"role": "user", "content": f"Current recipe (JSON):\n{json.dumps(recipe_json, ensure_ascii=False)}"},
    ]
    for turn in (conversation or [])[-24:]:
        messages.append({"role": turn.role, "content": turn.content})
    count = len(recipe_json.get("ingredients") or [])
    messages.append({
        "role": "user",
        "content": f"Instruction: {instruction}\n\n[The recipe has {count} ingredients. If this applies to all or "
                   f"every ingredient, check each of the {count} and include a change for each one it covers.]",
    })
    return messages


def _normalize_change_list(
    recipe: Recipe, existing: dict, raw_changes, counter: int
) -> tuple[list[Change], int]:
    """Validate a raw model-proposed change list against the recipe. Returns (changes, next_counter)."""
    changes: list[Change] = []

    for rc in raw_changes if isinstance(raw_changes, list) else []:
        if not isinstance(rc, dict):
            continue
        op = rc.get("op")
        if op not in ("update", "add", "remove"):
            continue

        field = rc.get("field") or ""
        target_id = rc.get("target_id")
        is_ingredient = field == "ingredients" or target_id is not None
        after = rc.get("after")

        if is_ingredient:
            field = "ingredients"
            if op in ("update", "remove"):
                target_id = str(target_id) if target_id is not None else None
                if target_id not in existing:
                    continue
                if op == "update" and isinstance(after, dict):
                    current = existing[target_id]
                    if after and all(current.get(k) == v for k, v in after.items()):
                        continue  # no-op
                    # A renamed ingredient that leaves ingredient_id untouched keeps the
                    # old DB link, so the UI displays the linked ingredient's canonical
                    # name instead of the new one and the change looks like it never
                    # applied. The model is told to null ingredient_id on a real
                    # substitution, but a minimal "only changed keys" diff easily omits
                    # it — so treat an unaddressed name change as breaking the link.
                    if "name" in after and "ingredient_id" not in after:
                        old_name = str(current.get("name") or "").strip().lower()
                        new_name = str(after.get("name") or "").strip().lower()
                        if old_name != new_name:
                            after = {**after, "ingredient_id": None}
            else:  # add
                if not isinstance(after, dict) or not str(after.get("name") or "").strip():
                    continue
                after = {
                    "id": f"ing-{uuid.uuid4().hex[:12]}",
                    "name": str(after.get("name")).strip(),
                    "amount": after.get("amount") or 0,
                    "unit": str(after.get("unit") or "").strip(),
                    "ingredient_id": after.get("ingredient_id"),
                    "group_name": after.get("group_name"),
                }
                target_id = after["id"]
        else:
            if field not in _AI_EDIT_ALLOWED_FIELDS or op != "update":
                continue
            target_id = None
            if after == getattr(recipe, field, None):
                continue  # no-op

        counter += 1
        changes.append(Change(
            id=f"chg-{counter}",
            op=op,
            field=field or "ingredients",
            target_id=target_id,
            label=str(rc.get("label") or "").strip() or f"{op} {field or 'ingredients'}",
            before=rc.get("before"),
            after=after,
            why=str(rc.get("why") or "").strip(),
        ))

    return changes, counter


def _normalize_suggestions(
    recipe: Recipe, existing: dict, raw_suggestions, counter: int
) -> tuple[list[Suggestion], int]:
    """Validate model-proposed diagnostic suggestions (e.g. 'cut the calories')."""
    suggestions: list[Suggestion] = []

    for i, rs in enumerate(raw_suggestions if isinstance(raw_suggestions, list) else [], start=1):
        if not isinstance(rs, dict):
            continue
        title = str(rs.get("title") or "").strip()
        rationale = str(rs.get("rationale") or "").strip()
        s_changes, counter = _normalize_change_list(recipe, existing, rs.get("changes"), counter)

        if not title and not rationale and not s_changes:
            continue  # nothing usable in this suggestion

        suggestions.append(Suggestion(
            id=f"sug-{i}",
            title=title or f"Option {i}",
            rationale=rationale,
            changes=s_changes,
        ))

    return suggestions[:4], counter


_INGREDIENT_DIFF_KEYS = ("name", "amount", "unit", "group_name", "ingredient_id")


def _ingredient_label(ing: dict) -> str:
    amount = ing.get("amount")
    unit = str(ing.get("unit") or "").strip()
    quantity = " ".join(str(p) for p in (amount, unit) if p not in (None, ""))
    return f"{ing.get('name') or 'Ingredient'} — {quantity}" if quantity else str(ing.get("name") or "Ingredient")


def _changes_from_proposed(recipe: Recipe, existing: dict, proposed_raw: dict) -> list[dict]:
    """Rebuild raw change entries by diffing the model's `proposed` block against the recipe.

    Models sometimes fill in `proposed` (the full updated fields) but leave `changes` empty, or list changes
    that fail validation. The cook would see a reply claiming edits and no cards, so derive the cards here.
    Ingredients missing from `proposed.ingredients` are not treated as removals: a model that returns a
    partial array would otherwise delete the rest of the recipe.
    """
    derived: list[dict] = []

    for field in ("title", "servings", "tags", "notes", "instructions", "cookbook"):
        if field in proposed_raw and proposed_raw[field] != getattr(recipe, field, None):
            derived.append({
                "op": "update", "field": field, "target_id": None,
                "label": f"Update {field}", "before": getattr(recipe, field, None),
                "after": proposed_raw[field], "why": "",
            })

    proposed_ingredients = proposed_raw.get("ingredients")
    if not isinstance(proposed_ingredients, list):
        return derived

    for ing in proposed_ingredients:
        if not isinstance(ing, dict):
            continue
        ing_id = str(ing["id"]) if ing.get("id") is not None else None
        current = existing.get(ing_id) if ing_id is not None else None
        if current is None:
            if str(ing.get("name") or "").strip():
                derived.append({
                    "op": "add", "field": "ingredients", "target_id": None,
                    "label": f"Add {_ingredient_label(ing)}", "before": None, "after": ing, "why": "",
                })
            continue
        after = {k: ing[k] for k in _INGREDIENT_DIFF_KEYS if k in ing and ing[k] != current.get(k)}
        if after:
            derived.append({
                "op": "update", "field": "ingredients", "target_id": ing_id,
                "label": f"{_ingredient_label(current)} → {_ingredient_label({**current, **after})}",
                "before": {k: current.get(k) for k in after}, "after": after, "why": "",
            })

    return derived


def _normalize_edit(recipe: Recipe, data: dict) -> AiEditResponse:
    """Sanitize raw model output: strip forbidden fields, re-key toggles, validate ingredient targets."""
    reply = str(data.get("reply") or "").strip()

    existing = {str(i.get("id")): i for i in (recipe.ingredients or []) if i.get("id") is not None}

    changes, counter = _normalize_change_list(recipe, existing, data.get("changes"), 0)
    suggestions, _ = _normalize_suggestions(recipe, existing, data.get("suggestions"), counter)

    proposed_raw = data.get("proposed")

    if not changes and not suggestions and isinstance(proposed_raw, dict):
        derived, _ = _normalize_change_list(
            recipe, existing, _changes_from_proposed(recipe, existing, proposed_raw), counter,
        )
        if derived:
            logger.warning(
                "AI edit returned no usable changes; derived %d from `proposed`. Raw changes: %.2000s",
                len(derived), json.dumps(data.get("changes"), ensure_ascii=False, default=str),
            )
            changes = derived
    if not changes and not suggestions and reply:
        logger.warning("AI edit produced a reply but no usable changes. Raw output: %.4000s",
                       json.dumps(data, ensure_ascii=False, default=str))

    proposed_clean = (
        {k: v for k, v in proposed_raw.items() if k in _AI_EDIT_ALLOWED_FIELDS}
        if isinstance(proposed_raw, dict)
        else {}
    )
    try:
        proposed = RecipeUpdate(**proposed_clean)
    except Exception:
        proposed = RecipeUpdate()

    return AiEditResponse(reply=reply, proposed=proposed, changes=changes, suggestions=suggestions)


_NON_METRIC_UNITS = {
    "tsp", "teaspoon", "teaspoons", "tbsp", "tablespoon", "tablespoons",
    "cup", "cups", "oz", "ounce", "ounces", "fl oz", "fluid ounce", "fluid ounces",
    "lb", "lbs", "pound", "pounds", "pint", "pints", "quart", "quarts", "gallon", "gallons",
    "pinch", "pinches", "dash", "dashes",
}

_GRAMS_CONVERSION_PROMPT = """You convert recipe ingredient amounts to grams. You get a JSON list of ingredients, \
each with an "id", "name", "amount" and "unit". For EVERY entry, work out how many grams that amount weighs, using \
that specific ingredient's real density or typical weight (a tablespoon of olive oil is not a tablespoon of flour; \
a teaspoon of salt is not a teaspoon of cayenne). A "unit" of ml means volume, so use that ingredient's density. A count unit (ea, each, clove, large, medium, piece) or a blank unit means whole items, so use the typical weight of one. Do not skip any entry and do not add any.

Return ONLY a JSON object: {"items": [{"id": "<same id>", "grams": <number>}]}. One item per input entry, same ids. \
"grams" is a number for the whole amount, not per unit. If an ingredient truly cannot be weighed, use null."""


_ROUNDABLE_UNITS = {"g", "gram", "grams", "ml", "milliliter", "milliliters", "millilitre", "millilitres"}


def _is_rounding_request(instruction: str) -> bool:
    text = instruction.lower()
    if not _says(text, "round"):
        return False
    # Conversions and scaling need the model; plain "round ... to whole numbers/grams" does not.
    if re.search(r"(?<![a-z])(?:convert|converted|non-metric|tsp|tbsp|cups?|oz|scale|double|halve)(?![a-z])", text):
        return False
    if not re.search(r"(?<![a-z])(?:all|every|each|everything|ingredients|amounts|numbers)(?![a-z])", text):
        return False  # "round the oil to 5g" is a specific edit, not a round-everything request
    return bool(re.search(r"(?<![a-z])(?:whole|nearest|decimal|grams?|g|integers?|ints?)(?![a-z])|x[.]0", text))


def _draft_rounding(recipe: Recipe, instruction: str) -> AiEditResponse:
    """Round every g/ml ingredient amount to a whole number. Pure arithmetic: no model, nothing skipped."""
    text = instruction.lower()
    mode = "up" if re.search(r"(?<![a-z])(?:up|ceil|ceiling)(?![a-z])", text) else "down" if re.search(r"(?<![a-z])(?:down|floor)(?![a-z])", text) else "nearest"
    rounders = {"up": lambda x: math.ceil(x - 1e-9), "down": lambda x: math.floor(x + 1e-9), "nearest": lambda x: math.floor(x + 0.5)}

    existing = {str(i.get("id")): i for i in (recipe.ingredients or []) if i.get("id") is not None}
    raw_changes: list[dict] = []
    for ing_id, ing in existing.items():
        unit = str(ing.get("unit") or "").strip().lower()
        try:
            amount = float(ing.get("amount") or 0)
        except (TypeError, ValueError):
            continue
        if unit not in _ROUNDABLE_UNITS or amount <= 0:
            continue
        new_amount = rounders[mode](amount)
        if new_amount == amount or new_amount <= 0:
            continue
        raw_changes.append({
            "op": "update", "field": "ingredients", "target_id": ing_id,
            "label": f"{ing.get('name')} — {amount:g} {ing.get('unit')} → {new_amount:g} {ing.get('unit')}",
            "before": {"amount": ing.get("amount")}, "after": {"amount": float(new_amount)},
            "why": f"Rounded {mode if mode != 'nearest' else 'to the nearest'} whole number.",
        })

    changes, _ = _normalize_change_list(recipe, existing, raw_changes, 0)
    if not changes:
        return AiEditResponse(reply="Nothing to round: every gram and ml amount is already a whole number.")
    return AiEditResponse(reply=f"Rounded {len(changes)} amounts {'up ' if mode == 'up' else 'down ' if mode == 'down' else ''}to whole numbers.", changes=changes)


def _says(text: str, *words: str, cutoff: float = 0.82) -> bool:
    """True if any word in `text` is (a typo of, or starts with) one of `words`: 'covert' ~ 'convert'."""
    for token in re.findall("[a-z]+", text.lower()):
        for word in words:
            if token[:1] == word[:1] and (
                token.startswith(word) or difflib.SequenceMatcher(None, token, word).ratio() >= cutoff
            ):
                return True
    return False


def _is_grams_conversion_request(instruction: str) -> bool:
    text = instruction.lower()
    if _says(text, "convert", "conversion", "metric", "imperial"):
        return True
    if re.search(r"(?<![a-z])non-?gram", text) or re.search(r"(?<![a-z])(?:to|into|in)[ ]+gram", text):
        return True
    # "...to gramz": a typo'd 'grams' right after to/into/in
    tokens = re.findall("[a-z]+", text)
    return any(
        tokens[i] in ("to", "into", "in") and _says(tokens[i + 1], "grams", "gram")
        for i in range(len(tokens) - 1)
    )


def _is_strict_non_gram(instruction: str) -> bool:
    """'non-gram' / 'not in grams' means everything that isn't grams: ml, counts ('1 ea') and blanks too."""
    text = instruction.lower()
    return bool(re.search(r"(?<![a-z])non-?gram", text) or re.search(r"(?<![a-z])not[ ]+in[ ]+gram", text))


def _rounding_mode(text: str):
    if not _says(text, "round"):
        return None
    if re.search(r"(?<![a-z])(?:up|ceil|ceiling)(?![a-z])", text):
        return "up"
    if re.search(r"(?<![a-z])(?:down|floor)(?![a-z])", text):
        return "down"
    return "nearest"


_ROUNDERS = {
    "up": lambda x: math.ceil(x - 1e-9),
    "down": lambda x: math.floor(x + 1e-9),
    "nearest": lambda x: math.floor(x + 0.5),
}


def _needs_grams(ing: dict, strict: bool) -> bool:
    unit = re.sub(r"[ ]+", " ", str(ing.get("unit") or "").lower().replace(".", "")).strip()
    try:
        amount = float(ing.get("amount") or 0)
    except (TypeError, ValueError):
        return False
    if amount <= 0 or unit in ("g", "gram", "grams"):
        return False
    return True if strict else unit in _NON_METRIC_UNITS


def _round_grams(grams: float) -> float:
    return round(grams, 1) if grams < 10 else float(round(grams))


async def _draft_grams_conversion(recipe: Recipe, instruction: str) -> AiEditResponse:
    """Convert every tsp/tbsp/cup/oz/lb ingredient to grams.

    The server picks the ingredients (so none is skipped) and the model only supplies each one's weight.
    """
    existing = {str(i.get("id")): i for i in (recipe.ingredients or []) if i.get("id") is not None}
    strict = _is_strict_non_gram(instruction)
    mode = _rounding_mode(instruction.lower())
    targets = [i for i in existing.values() if _needs_grams(i, strict)]
    if not targets:
        return AiEditResponse(reply="Nothing to convert: every ingredient is already in grams.")

    listing = [
        {"id": str(i["id"]), "name": i.get("name"), "amount": i.get("amount"), "unit": i.get("unit")}
        for i in targets
    ]
    raw = await AIService()._call(
        [
            {"role": "system", "content": _GRAMS_CONVERSION_PROMPT},
            {"role": "user", "content": json.dumps(listing, ensure_ascii=False)},
        ],
        response_format={"type": "json_object"},
    )
    try:
        items = _parse_json_block(raw).get("items")
    except ValueError as exc:
        raise RuntimeError(f"AI returned invalid JSON: {exc}") from exc

    grams_by_id: dict[str, float] = {}
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        try:
            grams = float(item.get("grams"))
        except (TypeError, ValueError):
            continue
        if grams > 0:
            grams_by_id[str(item.get("id"))] = grams

    raw_changes: list[dict] = []
    unconverted: list[str] = []
    for ing in targets:
        ing_id = str(ing["id"])
        grams = grams_by_id.get(ing_id)
        if grams is None:
            unconverted.append(str(ing.get("name") or ing_id))
            continue
        new_amount = _round_grams(grams)
        if mode:
            rounded = _ROUNDERS[mode](grams)
            new_amount = float(rounded) if rounded > 0 else new_amount
        before = {"amount": ing.get("amount"), "unit": ing.get("unit")}
        raw_changes.append({
            "op": "update", "field": "ingredients", "target_id": ing_id,
            "label": f"{ing.get('name')} — {ing.get('amount')} {ing.get('unit')} → {new_amount:g} g",
            "before": before, "after": {"amount": new_amount, "unit": "g"},
            "why": "Converted to grams using an estimated density for this ingredient.",
        })

    changes, _ = _normalize_change_list(recipe, existing, raw_changes, 0)
    reply = f"Converted {len(changes)} of {len(targets)} ingredients to grams"
    reply += f", rounded {mode} to whole numbers." if mode else "."
    if unconverted:
        reply += " Couldn't weigh: " + ", ".join(unconverted) + "."
    return AiEditResponse(reply=reply, changes=changes)


@router.post("/{recipe_id}/ai-edit", response_model=AiEditResponse)
async def ai_edit_recipe(recipe_id: int, payload: AiEditRequest, db: Session = Depends(get_db)):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    instruction = payload.instruction.strip()
    if not instruction:
        raise HTTPException(status_code=422, detail="Describe the change you want.")
    if len(instruction) > 2000:
        raise HTTPException(status_code=422, detail="Instruction is too long (2000 character maximum).")

    macros = _compute_macros(recipe, db)
    recipe_json = _recipe_for_ai(recipe, macros)

    if not payload.draft:
        # Plain conversation: no JSON contract and no change fields, so nothing can be proposed.
        messages = _build_chat_messages(recipe_json, payload.conversation, instruction)
        try:
            reply = await AIService()._call(messages)
        except ValueError as exc:  # missing API key
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            logger.error("AI chat failed: %s", exc)
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return AiEditResponse(reply=reply)

    if _is_grams_conversion_request(instruction):
        try:
            return await _draft_grams_conversion(recipe, instruction)
        except ValueError as exc:  # missing API key
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            logger.error("AI grams conversion failed: %s", exc)
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    if _is_rounding_request(instruction):
        return _draft_rounding(recipe, instruction)

    # A draft is a fresh request: the chat history is deliberately not sent.
    messages = _build_edit_messages(recipe_json, [], instruction)

    try:
        raw = await AIService()._call(messages, response_format={"type": "json_object"})
    except ValueError as exc:  # missing API key
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        logger.error("AI edit failed: %s", exc)
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    try:
        data = _parse_json_block(raw)
    except ValueError as exc:
        raise HTTPException(status_code=502, detail=f"AI returned invalid JSON: {exc}") from exc

    return _normalize_edit(recipe, data)


def _compute_macros(recipe: Recipe, db: Session) -> MacrosResponse:
    ingredients = recipe.ingredients or []
    servings = recipe.servings or 1
    total_count = len(ingredients)
    matched_count = 0
    totals = {"calories": 0.0, "protein": 0.0, "carbs": 0.0, "fat": 0.0}
    breakdown: list[IngredientBreakdown] = []

    for ing in ingredients:
        rid = ing.get("id") or None
        ing_name = (ing.get("name") or "").strip()
        amount_raw = ing.get("amount") or 0
        unit_raw = str(ing.get("unit") or "")
        amount_display = f"{amount_raw} {unit_raw}".strip()

        db_ing = None
        ing_id = ing.get("ingredient_id")
        if ing_id:
            db_ing = db.query(Ingredient).filter(Ingredient.id == int(ing_id)).first()
        if db_ing is None and ing_name:
            db_ing = db.query(Ingredient).filter(Ingredient.name.ilike(ing_name)).first()

        if db_ing is None or any(v is None for v in [db_ing.calories, db_ing.protein, db_ing.carbs, db_ing.fat]):
            breakdown.append(IngredientBreakdown(
                recipe_ingredient_id=rid, name=ing_name, amount_display=amount_display,
                calories=None, protein=None, carbs=None, fat=None, matched=False,
            ))
            continue

        amount = float(amount_raw)
        factor, note = macro_factor(db_ing, amount, unit_raw, ing_name)
        if factor is None:
            breakdown.append(IngredientBreakdown(
                recipe_ingredient_id=rid, name=ing_name, amount_display=amount_display,
                calories=None, protein=None, carbs=None, fat=None, matched=False, note=note,
            ))
            continue
        cal = db_ing.calories * factor
        prot = db_ing.protein * factor
        carbs_v = db_ing.carbs * factor
        fat_v = db_ing.fat * factor

        totals["calories"] += cal
        totals["protein"] += prot
        totals["carbs"] += carbs_v
        totals["fat"] += fat_v
        matched_count += 1

        breakdown.append(IngredientBreakdown(
            recipe_ingredient_id=rid, name=db_ing.name, amount_display=amount_display,
            calories=round(cal, 1), protein=round(prot, 1),
            carbs=round(carbs_v, 1), fat=round(fat_v, 1), matched=True,
        ))

    per_serving = {k: v / servings for k, v in totals.items()}

    return MacrosResponse(
        per_serving=MacroValues(**{k: round(v, 1) for k, v in per_serving.items()}),
        total=MacroValues(**{k: round(v, 1) for k, v in totals.items()}),
        servings=servings,
        matched_count=matched_count,
        total_count=total_count,
        breakdown=breakdown,
    )


@router.get("/{recipe_id}/macros", response_model=MacrosResponse)
def get_recipe_macros(recipe_id: int, db: Session = Depends(get_db)):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    return _compute_macros(recipe, db)


def _tag_set(recipe: Recipe) -> set[str]:
    return {t.strip().lower() for t in (recipe.tags or []) if isinstance(t, str) and t.strip()}


def _linked_ingredient_ids(recipe: Recipe) -> set[int]:
    return {
        ing.get("ingredient_id")
        for ing in (recipe.ingredients or [])
        if isinstance(ing, dict) and ing.get("ingredient_id") is not None
    }


# Shared tags count for more than shared ingredients: a tag is a deliberate label, while an
# ingredient overlap can be coincidental (e.g. both recipes use salt).
@router.get("/{recipe_id}/similar", response_model=list[RecipeResponse])
def get_similar_recipes(recipe_id: int, db: Session = Depends(get_db)):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    tags = _tag_set(recipe)
    ingredient_ids = _linked_ingredient_ids(recipe)

    scored = []
    for other in db.query(Recipe).filter(Recipe.id != recipe_id).all():
        shared_tags = len(tags & _tag_set(other))
        shared_ingredients = len(ingredient_ids & _linked_ingredient_ids(other))
        score = shared_tags * 2 + shared_ingredients
        if score > 0:
            scored.append((score, other))

    scored.sort(key=lambda pair: (-pair[0], (pair[1].title or "").lower()))
    return [other for _, other in scored[:4]]


class ShoppingListRequest(BaseModel):
    recipe_ids: list[int]


class ShoppingListItem(BaseModel):
    name: str
    # Formatted quantity, e.g. "4 slices"; empty when the recipe gave none.
    amount: str = ""
    # The library ingredient this line came from. None for recipe lines that never matched
    # one; those can't be linked to a Walmart product.
    ingredient_id: Optional[int] = None
    walmart_item_id: Optional[str] = None
    walmart_package_size: Optional[str] = None
    # Packages to put in the Walmart cart. None when it can't be worked out (no package size,
    # or one that doesn't measure like the recipe amount); the cart then gets one.
    walmart_quantity: Optional[int] = None

    @computed_field
    @property
    def line(self) -> str:
        return f"{self.name} - {self.amount}" if self.amount else self.name


def _fmt_amount(value: float) -> str:
    rounded = round(value, 2)
    return str(int(rounded)) if rounded == int(rounded) else str(rounded)


class SuggestTagsRequest(BaseModel):
    recipe_name: Optional[str] = None
    ingredients: Optional[str] = None
    instructions: Optional[str] = None


class SuggestTagsResponse(BaseModel):
    tags: list[str]


@router.post("/suggest-tags", response_model=SuggestTagsResponse)
async def suggest_tags(payload: SuggestTagsRequest):
    parts = []
    if payload.recipe_name:
        parts.append(f"Recipe name: {payload.recipe_name}")
    if payload.ingredients:
        parts.append(f"Ingredients:\n{payload.ingredients}")
    if payload.instructions:
        parts.append(f"Instructions:\n{payload.instructions[:1000]}")
    if not parts:
        return SuggestTagsResponse(tags=[])
    try:
        result = await AIService().complete_with_system(TAG_GENERATION_SYSTEM_PROMPT, "\n\n".join(parts))
        import json as _json
        tags = _json.loads(result)
        if isinstance(tags, list):
            return SuggestTagsResponse(tags=[str(t).lower().strip() for t in tags if str(t).strip()][:6])
    except Exception:
        pass
    return SuggestTagsResponse(tags=[])


def _build_shopping_list(recipe_ids: list[int], db: Session) -> list[ShoppingListItem]:
    if not recipe_ids:
        return []

    db_recipes = db.query(Recipe).filter(Recipe.id.in_(recipe_ids)).all()

    # ingredient_id → {name, walmart_item_id, total_grams, dominant_unit, dominant_grams, is_count, count_total}
    merged: dict[int, dict] = {}
    unmatched: list[tuple[str, float, str]] = []

    for recipe in db_recipes:
        for ing in (recipe.ingredients or []):
            ing_id = ing.get("ingredient_id")
            name = (ing.get("name") or "").strip()
            unit_raw = str(ing.get("unit") or "").strip()
            try:
                amount = float(ing.get("amount") or 0)
            except (ValueError, TypeError):
                amount = 0.0

            if not ing_id:
                unmatched.append((name, amount, unit_raw))
                continue

            db_ing = db.query(Ingredient).filter(Ingredient.id == int(ing_id)).first()
            grams, _ = ingredient_grams(db_ing, amount, unit_raw, name)
            display_name = db_ing.name if db_ing else name

            if ing_id not in merged:
                merged[ing_id] = {
                    "name": display_name,
                    "walmart_item_id": db_ing.walmart_item_id if db_ing else None,
                    "walmart_package_size": db_ing.walmart_package_size if db_ing else None,
                    # One piece's weight, so a count package ("3 count" peppers) can cover grams.
                    "piece_grams": (
                        (piece_weight(db_ing.unit, db_ing.serving_grams, db_ing.serving_quantity) if db_ing else None)
                        or count_weight_lookup(display_name)
                    ),
                    "total_grams": grams,
                    "dominant_unit": unit_raw,
                    "dominant_grams": grams if grams is not None else 0.0,
                    "dominant_amount": amount if grams is not None else 0.0,
                    "is_count": grams is None,
                    "count_total": amount if grams is None else 0.0,
                }
            else:
                entry = merged[ing_id]
                if grams is not None:
                    entry["total_grams"] = (entry["total_grams"] or 0.0) + grams
                    if grams > entry["dominant_grams"]:
                        entry["dominant_unit"] = unit_raw
                        entry["dominant_grams"] = grams
                        entry["dominant_amount"] = amount
                    entry["is_count"] = False
                else:
                    entry["count_total"] += amount

    items: list[ShoppingListItem] = []

    for ing_id, entry in merged.items():
        name = entry["name"]
        need_grams = need_count = None
        if entry["is_count"]:
            total = entry["count_total"]
            unit = entry["dominant_unit"]
            amount_text = f"{_fmt_amount(total)}{' ' + unit if unit else ''}"
            need_count = total
        else:
            total_g = entry["total_grams"] or 0.0
            dom_unit = entry["dominant_unit"] or "g"
            factor = UNIT_TO_GRAMS.get(dom_unit.lower())
            if factor is None:
                # "slices", "whole", "serving"…: grams came from the ingredient's piece weight,
                # so convert back with that same weight or the grams get labelled as pieces.
                per_unit = entry["dominant_grams"] / entry["dominant_amount"] if entry["dominant_amount"] else 0.0
                factor = per_unit if per_unit > 0 else 1.0
            converted = total_g / factor
            amount_text = f"{_fmt_amount(converted)} {dom_unit}"
            need_grams = total_g
            # A count package needs pieces: "36 pieces" as written, or grams turned back into
            # pieces by the ingredient's piece weight (100 g of bell pepper is about 1 pepper).
            if dom_unit.lower() not in UNIT_TO_GRAMS:
                need_count = converted
            elif entry["piece_grams"]:
                need_count = total_g / entry["piece_grams"]
        package_size = entry["walmart_package_size"] if entry["walmart_item_id"] else None
        items.append(ShoppingListItem(
            name=name, amount=amount_text, ingredient_id=int(ing_id),
            walmart_item_id=entry["walmart_item_id"],
            walmart_package_size=package_size,
            walmart_quantity=walmart.packs_needed(package_size, need_grams, need_count),
        ))

    for name, amount, unit in unmatched:
        if not name:
            continue
        amt_str = _fmt_amount(amount) if amount else ""
        suffix = f"{' ' + unit if unit else ''}" if amt_str else ""
        items.append(ShoppingListItem(name=name, amount=amt_str + suffix))

    items.sort(key=lambda item: item.line.lower())
    return items


@router.post("/shopping-list", response_class=PlainTextResponse)
def generate_shopping_list(payload: ShoppingListRequest, db: Session = Depends(get_db)):
    items = _build_shopping_list(payload.recipe_ids, db)
    return PlainTextResponse("\n".join(item.line for item in items))


@router.post("/shopping-list/items", response_model=list[ShoppingListItem])
def generate_shopping_list_items(payload: ShoppingListRequest, db: Session = Depends(get_db)):
    """The same list as /shopping-list, one entry per line, plus what the Walmart links need."""
    return _build_shopping_list(payload.recipe_ids, db)


@router.get("/export-all")
def export_all_recipes(db: Session = Depends(get_db)):
    recipes = db.query(Recipe).order_by(Recipe.created_at.asc()).all()
    buf = io.BytesIO()
    used: set[str] = set()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for recipe in recipes:
            base = _slugify(recipe.title or "recipe")
            slug = base
            counter = 2
            while slug in used:
                slug = f"{base}-{counter}"
                counter += 1
            used.add(slug)
            zf.writestr(f"{slug}.md", _recipe_to_markdown(recipe))
    filename = f"mise-recipes-{date.today().isoformat()}.zip"
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/cookbooks", response_model=list[str])
def list_cookbooks(db: Session = Depends(get_db)):
    rows = (
        db.query(Recipe.cookbook)
        .filter(Recipe.cookbook.isnot(None), Recipe.cookbook != "")
        .distinct()
        .order_by(Recipe.cookbook.asc())
        .all()
    )
    return [r.cookbook for r in rows]


@router.get("", response_model=list[RecipeResponse])
def list_recipes(db: Session = Depends(get_db)):
    return db.query(Recipe).order_by(Recipe.created_at.desc()).all()


@router.get("/{recipe_id}/export")
def export_recipe(recipe_id: int, db: Session = Depends(get_db)):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")
    slug = _slugify(recipe.title or "recipe")
    return Response(
        content=_recipe_to_markdown(recipe).encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{slug}.md"'},
    )


@router.get("/{recipe_id}", response_model=RecipeResponse)
def get_recipe(recipe_id: int, db: Session = Depends(get_db)):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")
    return recipe


@router.post("/{recipe_id}/duplicate", response_model=RecipeResponse, status_code=201)
def duplicate_recipe(recipe_id: int, db: Session = Depends(get_db)):
    original = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not original:
        raise HTTPException(status_code=404, detail="Recipe not found")

    duplicate = Recipe(
        title=f"{original.title} (copy)",
        servings=original.servings,
        tags=list(original.tags or []),
        ingredients=deepcopy(original.ingredients or []),
        steps=deepcopy(original.steps or []),
        notes=original.notes,
        instructions=original.instructions,
        source_url=original.source_url,
        cookbook=original.cookbook,
        image_url=original.image_url,
    )
    db.add(duplicate)
    db.commit()
    db.refresh(duplicate)
    return duplicate


@router.post("", response_model=RecipeResponse, status_code=201)
def create_recipe(data: RecipeCreate, db: Session = Depends(get_db)):
    recipe = Recipe(**data.model_dump())
    db.add(recipe)
    db.commit()
    db.refresh(recipe)
    return recipe


@router.patch("/{recipe_id}", response_model=RecipeResponse)
def update_recipe(recipe_id: int, data: RecipeUpdate, db: Session = Depends(get_db)):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")
    for field, value in data.model_dump(exclude_unset=True).items():
        setattr(recipe, field, value)
    recipe.updated_at = utcnow()
    db.commit()
    db.refresh(recipe)
    return recipe


@router.delete("/{recipe_id}")
def delete_recipe(recipe_id: int, db: Session = Depends(get_db)):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")
    db.delete(recipe)
    db.commit()
    return {"deleted": True}
