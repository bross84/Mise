import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { CalendarCheck, CalendarPlus, ChefHat, ChevronDown, ChevronUp, Copy, Download, GripVertical, Pencil, Share2, Shuffle, Sparkles, Star, Trash2, X } from 'lucide-react'
import { MarkdownField, MarkdownText } from '../components/MarkdownText.jsx'
import AiAssistPanel from '../components/AiAssistPanel.jsx'
import IngredientSearchPanel from '../components/IngredientSearchPanel.jsx'
import RecipeImage from '../components/RecipeImage.jsx'
import { toTitleCase } from '../utils/text.js'
import { formatDecimal, parseDecimal } from '../utils/amounts.js'
import { scaleIngredients, scaleMacroTotals, scalingChangesAmounts } from '../utils/scaling.js'
import { resolveUploadUrl } from '../utils/uploads.js'
import { useMealPlan } from '../context/MealPlanContext.jsx'
import {
  deleteRecipe,
  duplicateRecipe,
  getCookbooks,
  getIngredients,
  getRecipe,
  getRecipeMacros,
  getSimilarRecipes,
  suggestTags,
  updateRecipe,
} from '../api/client.js'

function formatScaledAmount(amount) {
  return Number(Number(amount).toPrecision(12))
}

function formatTimerLabel(timerSeconds) {
  if (timerSeconds < 60) {
    return `${timerSeconds} sec`
  }

  return `${Math.round(timerSeconds / 60)} min`
}

function StarRating({ value, onChange, className = 'mt-4' }) {
  const [hovered, setHovered] = useState(0)
  const displayed = hovered || value || 0

  return (
    <div className={`${className} flex items-center gap-1`} role="group" aria-label="Star rating">
      {[1, 2, 3, 4, 5].map((star) => (
        <button
          key={star}
          type="button"
          onClick={() => onChange(value === star ? 0 : star)}
          onMouseEnter={() => setHovered(star)}
          onMouseLeave={() => setHovered(0)}
          aria-label={`Rate ${star} star${star !== 1 ? 's' : ''}`}
          aria-pressed={value === star}
          className="rounded text-amber-400 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
        >
          <Star
            size={20}
            className={star <= displayed ? 'fill-amber-400 text-amber-400' : 'fill-none text-mise-600'}
          />
        </button>
      ))}
    </div>
  )
}

const inputCls =
  'w-full rounded border border-mise-800 bg-mise-950 px-3 py-2 text-sm text-mise-300 placeholder:text-mise-500 focus:border-mise-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ember'
// For flex rows where the field sets its own width (w-full would override it).
const inputRowCls = inputCls.replace('w-full ', '')

// Toolbar icon buttons: 44px touch targets on a phone, compact from `sm` up.
const toolbarBtnCls =
  'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded border border-mise-800 px-2.5 py-2 text-sm font-medium text-mise-400 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember sm:min-h-0 sm:min-w-0'

// Cook is the main kitchen action: filled, labeled at every size, and a full-width row on a phone.
const cookBtnCls =
  'inline-flex min-h-11 w-full shrink-0 items-center justify-center gap-2 rounded bg-ember px-4 py-2 text-sm font-semibold text-mise-950 transition hover:bg-ember-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember sm:min-h-0 sm:w-auto'

const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8001/api'

const INGREDIENT_COLLAPSE_THRESHOLD = 10

function RecipeHeroImage({ recipeId, imageUrl, onImageChange }) {
  const fileInputRef = useRef(null)
  const urlInputRef = useRef(null)
  const [uploading, setUploading] = useState(false)
  const [showUrlInput, setShowUrlInput] = useState(false)
  const [urlDraft, setUrlDraft] = useState('')

  const handleUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(`${API_BASE_URL}/recipes/${encodeURIComponent(recipeId)}/image`, {
        method: 'POST',
        body: form,
      })
      if (!res.ok) throw new Error('Upload failed')
      const data = await res.json()
      onImageChange(data.image_url)
    } catch {
      // leave existing image unchanged on error
    } finally {
      setUploading(false)
      e.target.value = ''
    }
  }

  const handleUrlSave = async () => {
    const url = urlDraft.trim()
    if (!url) return
    try {
      await updateRecipe(recipeId, { image_url: url })
      onImageChange(url)
      setShowUrlInput(false)
      setUrlDraft('')
    } catch {
      // ignore
    }
  }

  const handleDelete = async () => {
    try {
      await fetch(`${API_BASE_URL}/recipes/${encodeURIComponent(recipeId)}/image`, { method: 'DELETE' })
      onImageChange(null)
    } catch {
      // ignore
    }
  }

  const resolvedUrl = resolveUploadUrl(imageUrl)

  return (
    <div className="group relative aspect-square w-full overflow-hidden rounded border border-theme bg-mise-900">
      {resolvedUrl ? (
        <img
          src={resolvedUrl}
          alt=""
          className="h-full w-full object-cover"
          loading="lazy"
          onError={() => onImageChange(null)}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-mise-500">
          <span className="text-4xl" aria-hidden="true">🍽️</span>
          <span className="text-xs">No image</span>
        </div>
      )}

      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-mise-950/60 opacity-0 transition-opacity group-hover:opacity-100">
        {showUrlInput ? (
          <div className="flex w-72 items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <input
              ref={urlInputRef}
              type="url"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleUrlSave(); if (e.key === 'Escape') { setShowUrlInput(false); setUrlDraft('') } }}
              placeholder="https://..."
              autoFocus
              className="min-w-0 flex-1 rounded border border-mise-700 bg-mise-900/95 px-2.5 py-1.5 text-xs text-mise-300 placeholder:text-mise-600 focus:border-mise-500 focus:outline-none"
            />
            <button type="button" onClick={handleUrlSave} className="rounded border border-mise-700 bg-mise-900/95 px-2.5 py-1.5 text-xs font-medium text-mise-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember">Save</button>
            <button type="button" onClick={() => { setShowUrlInput(false); setUrlDraft('') }} className="rounded border border-mise-700 bg-mise-900/95 px-2.5 py-1.5 text-xs text-mise-500 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember">✕</button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleUpload} />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="rounded border border-mise-700 bg-mise-900/90 px-3 py-1.5 text-xs font-medium text-mise-300 transition hover:border-mise-600 hover:text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
            >
              {uploading ? 'Uploading…' : resolvedUrl ? 'Replace file' : 'Upload file'}
            </button>
            <button
              type="button"
              onClick={() => setShowUrlInput(true)}
              className="rounded border border-mise-700 bg-mise-900/90 px-3 py-1.5 text-xs font-medium text-mise-300 transition hover:border-mise-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
            >
              Use URL
            </button>
            {resolvedUrl && (
              <button
                type="button"
                onClick={handleDelete}
                className="rounded border border-mise-700 bg-mise-900/90 px-3 py-1.5 text-xs font-medium text-mise-500 transition hover:border-rose-700 hover:text-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
              >
                Remove
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function stepsToInstructions(steps) {
  if (!steps || steps.length === 0) return ''
  return steps.map((step, i) => {
    const title = step.title?.trim()
    const content = step.content?.trim()
    if (title && content) return `${i + 1}. ${title}\n${content}`
    return `${i + 1}. ${title || content || ''}`
  }).join('\n\n').trim()
}

function makeDraftIngredient(values = {}) {
  return {
    id: values.id ?? `ing-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: values.name ?? '',
    amount: values.amount ?? '',
    unit: values.unit ?? '',
    ingredient_id: values.ingredient_id ?? null,
    group_name: values.group_name ?? null,
  }
}

// A row is "not linked" once it has a name but no ingredient-database match. Blank rows
// are excluded: they're dropped on save, so flagging them would only add noise.
function isUnlinked(ing) {
  return !ing.ingredient_id && Boolean(ing.name.trim())
}

// Collapses an ordered ingredient list into contiguous { name, items } sections.
// A null/blank group_name yields a section with name === null (rendered without a heading).
function groupIngredients(list) {
  const sections = []
  for (const ingredient of list) {
    const name = (ingredient.group_name || '').trim() || null
    const last = sections[sections.length - 1]
    if (last && last.name === name) {
      last.items.push(ingredient)
    } else {
      sections.push({ name, items: [ingredient] })
    }
  }
  return sections
}

// Linked rows open in the editor under their database name, matching what view mode shows;
// the name typed at import time ("green peppers") is only a fallback for unlinked rows.
function recipeToDraft(recipe, ingredientMap = {}) {
  return {
    title: recipe.title ?? '',
    servings: recipe.servings ?? 1,
    tags: Array.isArray(recipe.tags) ? [...recipe.tags] : [],
    notes: recipe.notes ?? '',
    instructions: recipe.instructions ?? stepsToInstructions(recipe.steps ?? []),
    source_url: recipe.source_url ?? '',
    cookbook: recipe.cookbook ?? '',
    ingredients: (recipe.ingredients ?? []).map((ing) =>
      makeDraftIngredient({ ...ing, name: ingredientMap[ing.ingredient_id] ?? ing.name }),
    ),
  }
}

function buildRecipeJsonLd(recipe) {
  const ingredients = (recipe.ingredients ?? []).map((ingredient) => {
    const amount = ingredient.amount !== undefined && ingredient.amount !== null ? `${ingredient.amount} ` : ''
    const unit = ingredient.unit ? `${ingredient.unit} ` : ''
    return `${amount}${unit}${ingredient.name ?? ''}`.trim()
  })

  const instructions = (recipe.steps ?? []).map((step, index) => ({
    '@type': 'HowToStep',
    name: step.title?.trim() || `Step ${index + 1}`,
    text: step.content?.trim() || step.title?.trim() || '',
  }))

  const macros = recipe.macros ?? recipe.nutrition
  const nutrition = macros
    ? {
        '@type': 'NutritionInformation',
        calories: `${macros.calories} calories`,
        proteinContent: `${macros.protein}g`,
        carbohydrateContent: `${macros.carbs}g`,
        fatContent: `${macros.fat}g`,
      }
    : undefined

  return {
    '@context': 'https://schema.org',
    '@type': 'Recipe',
    name: recipe.title ?? '',
    recipeYield: recipe.servings === 1 ? '1 serving' : `${recipe.servings ?? 1} servings`,
    recipeIngredient: ingredients,
    recipeInstructions: instructions,
    ...(nutrition ? { nutrition } : {}),
  }
}

function CookMode({ recipe, scaledIngredients, steps, onExit }) {
  const [checked, setChecked] = useState(() => new Set())

  useEffect(() => {
    if (!navigator.wakeLock) return

    let active = true
    let requesting = false
    let wakeLock = null

    async function acquireWakeLock() {
      if (document.visibilityState !== 'visible' || requesting) return
      if (wakeLock && !wakeLock.released) return

      requesting = true
      try {
        const lock = await navigator.wakeLock.request('screen')
        if (active) {
          wakeLock = lock
        } else {
          await lock.release()
        }
      } catch {
        // The browser or device can deny a wake lock request.
      } finally {
        requesting = false
      }
    }

    document.addEventListener('visibilitychange', acquireWakeLock)
    void acquireWakeLock()

    return () => {
      active = false
      document.removeEventListener('visibilitychange', acquireWakeLock)
      if (wakeLock && !wakeLock.released) void wakeLock.release().catch(() => {})
    }
  }, [])

  const toggle = (id) => setChecked((prev) => {
    const next = new Set(prev)
    next.has(id) ? next.delete(id) : next.add(id)
    return next
  })

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-mise-950 px-4 py-6">
      <div className="mx-auto max-w-2xl">
        <div className="mb-6 flex items-center justify-between">
          <h1 className="font-display text-2xl font-semibold text-mise-300">{recipe.title}</h1>
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-2 rounded border border-mise-800 px-3 py-2 text-sm font-medium text-mise-400 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
          >
            <X size={14} />
            Exit cook mode
          </button>
        </div>

        <section className="rounded border border-theme bg-mise-900 p-4">
          <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Ingredients</h2>
          <div className="mt-4 space-y-4">
            {groupIngredients(scaledIngredients).map((section, si) => (
              <div key={`${section.name ?? "ungrouped"}-${si}`}>
                {section.name && (
                  <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.15em] text-mise-500">
                    {section.name}
                  </h3>
                )}
                <ul className="space-y-2">
                  {section.items.map((ingredient) => {
                    const done = checked.has(ingredient.id)
                    return (
                      <li key={ingredient.id}>
                        <button
                          type="button"
                          onClick={() => toggle(ingredient.id)}
                          className={`flex w-full items-center gap-3 rounded border px-3 py-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember ${
                            done
                              ? 'border-mise-800 bg-mise-950/30 opacity-50'
                              : 'border-theme bg-mise-950/50 hover:border-mise-700'
                          }`}
                        >
                          <span className={[
                            'flex h-5 w-5 shrink-0 items-center justify-center rounded border text-xs font-bold transition',
                            done ? 'border-ember bg-ember text-white' : 'border-mise-700',
                          ].join(' ')}>
                            {done && '✓'}
                          </span>
                          <span className={`flex-1 text-sm ${done ? 'line-through text-mise-600' : 'text-mise-400'}`}>
                            {ingredient.displayName ?? ingredient.name}
                          </span>
                          <span className={`shrink-0 text-sm font-medium ${done ? 'text-mise-600' : 'text-mise-300'}`}>
                            {ingredient.scaledAmount} {ingredient.unit}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {recipe.instructions ? (
          <section className="mt-6 rounded border border-theme bg-mise-900 p-4">
            <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Instructions</h2>
            <div className="mt-4 text-mise-300"><MarkdownText text={recipe.instructions} /></div>
          </section>
        ) : steps.length > 0 ? (
          <section className="mt-6 rounded border border-theme bg-mise-900 p-4">
            <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Steps</h2>
            <ol className="mt-4 space-y-3">
              {steps.map((step, index) => (
                <li key={step.id} className="rounded border border-theme bg-mise-950/50 px-4 py-3">
                  <p className="text-sm font-medium text-mise-500">Step {index + 1}</p>
                  <p className="mt-1 text-base font-semibold text-mise-300">{step.title}</p>
                  <p className="mt-1 text-sm text-mise-400">{step.content}</p>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
      </div>
    </div>
  )
}

function RecipeDetail() {
  const navigate = useNavigate()
  const location = useLocation()
  const { id } = useParams()
  const { items: mealPlanItems, recipeIds: mealPlanRecipeIds, add: addToMealPlan, remove: removeFromMealPlan } = useMealPlan()
  const [addingToMealPlan, setAddingToMealPlan] = useState(false)
  const [duplicating, setDuplicating] = useState(false)
  const [cookMode, setCookMode] = useState(false)
  const [assistOpen, setAssistOpen] = useState(false)
  const [savingScale, setSavingScale] = useState(false)
  const [cookbooks, setCookbooks] = useState([])
  const [similarRecipes, setSimilarRecipes] = useState([])
  const [recipe, setRecipe] = useState(null)
  const [mode, setMode] = useState('per-serving')
  // Per Serving mode: how many portions the recipe is split into
  const [servings, setServings] = useState(1)
  // Scale Recipe mode: the multiplier applied to every ingredient amount
  const [scale, setScale] = useState(1)
  // What's being typed in the box; null when it isn't being edited
  const [boxDraft, setBoxDraft] = useState(null)
  // Phone only: whether the servings & scaling panel is expanded (always shown from sm up)
  const [showScaling, setShowScaling] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [ingredientMap, setIngredientMap] = useState({})
  const [macros, setMacros] = useState(null)
  // Per serving first: that's the number you eat and plan around.
  const [macroView, setMacroView] = useState('per-serving')

  const [editing, setEditing] = useState(false)
  const [showAllIngredients, setShowAllIngredients] = useState(false)
  const [draft, setDraft] = useState(null)
  const [openIngredientSearchId, setOpenIngredientSearchId] = useState(null)
  const [tagInput, setTagInput] = useState('')
  const [suggestingTags, setSuggestingTags] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [copyConfirmationVisible, setCopyConfirmationVisible] = useState(false)
  const copyConfirmationTimerRef = useRef(null)

  useEffect(() => {
    let active = true

    async function loadRecipe() {
      try {
        setLoading(true)
        setError('')
        setShowAllIngredients(false)
        const [data, ingredientList, macroData, cookbookList, similar] = await Promise.all([
          getRecipe(id),
          getIngredients(),
          getRecipeMacros(id).catch(() => null),
          getCookbooks().catch(() => []),
          getSimilarRecipes(id).catch(() => []),
        ])
        setCookbooks(Array.isArray(cookbookList) ? cookbookList : [])
        setSimilarRecipes(Array.isArray(similar) ? similar : [])

        if (!active) {
          return
        }

        const map = {}
        for (const ing of (Array.isArray(ingredientList) ? ingredientList : [])) {
          map[ing.id] = ing.name
        }
        setIngredientMap(map)
        setMacros(macroData)
        setRecipe(data)
        setServings(data?.servings ?? 1)
        setScale(1)

        if (location.state?.autoEdit) {
          setDraft(recipeToDraft(data, map))
          setOpenIngredientSearchId(null)
          setTagInput('')
          setSaveError('')
          setEditing(true)
          navigate(location.pathname, { replace: true, state: null })
        }
      } catch (requestError) {
        if (!active) {
          return
        }

        setRecipe(null)
        setError(requestError instanceof Error ? requestError.message : 'Failed to load recipe.')
      } finally {
        if (active) {
          setLoading(false)
        }
      }
    }

    void loadRecipe()

    return () => {
      active = false
    }
  }, [id])

  useEffect(() => {
    if (!recipe) {
      return undefined
    }

    const scriptId = `recipe-json-ld-${recipe.id}`
    document.getElementById(scriptId)?.remove()

    const script = document.createElement('script')
    script.id = scriptId
    script.type = 'application/ld+json'
    script.textContent = JSON.stringify(buildRecipeJsonLd(recipe))
    document.head.appendChild(script)

    return () => {
      script.remove()
    }
  }, [recipe])

  useEffect(() => {
    return () => {
      if (copyConfirmationTimerRef.current) {
        window.clearTimeout(copyConfirmationTimerRef.current)
      }
    }
  }, [])

  const handleModeChange = (nextMode) => {
    setMode(nextMode)
    setServings(recipe?.servings ?? 1)
    setScale(1)
    setBoxDraft(null)
  }

  // One box, two meanings: portions in Per Serving mode, a multiplier in Scale Recipe mode.
  const inScaleMode = mode === 'scale'
  const boxValue = inScaleMode ? scale : servings
  const setBoxValue = inScaleMode ? setScale : setServings

  // The stepper moves by 1 and keeps any decimals (1.5 -> 2.5); typing sets any amount.
  const stepBox = (delta) => {
    setBoxDraft(null)
    setBoxValue((current) => {
      const next = Number((current + delta).toPrecision(12))
      return next > 0 ? next : current
    })
  }

  const handleBoxInput = (e) => {
    setBoxDraft(e.target.value)
    const parsed = parseDecimal(e.target.value)
    if (parsed !== null) setBoxValue(parsed)
  }

  // Saved servings are whole numbers, so a fractional portion count is for viewing only.
  const servingsAreWhole = Number.isInteger(servings)

  // Re-pull calculated macros after any change that affects ingredients or servings.
  const refreshMacros = () => {
    getRecipeMacros(id).then(setMacros).catch(() => setMacros(null))
  }

  const recipeServings = recipe?.servings > 0 ? recipe.servings : 1

  // Scale Recipe mode multiplies every amount exactly (no rounding). Per Serving mode leaves the
  // amounts alone.
  const scaledAmounts = useMemo(
    () => scaleIngredients(recipe?.ingredients ?? [], inScaleMode ? scale : 1),
    [recipe, inScaleMode, scale],
  )
  const scaleChangesRecipe = inScaleMode && scalingChangesAmounts(scaledAmounts)
  const scaledMacros = useMemo(() => scaleMacroTotals(macros, scaledAmounts), [macros, scaledAmounts])

  const displayMacros = useMemo(() => {
    if (!macros || macros.matched_count === 0 || !scaledMacros) return null
    // Scale mode changes the total and keeps the portions; Per Serving mode keeps the total and
    // changes how many portions it is split into. Per serving is always total / portions.
    const portions = inScaleMode ? recipeServings : (servings > 0 ? servings : 1)
    const divisor = macroView === 'total' ? 1 : portions
    return {
      calories: scaledMacros.calories / divisor,
      protein: scaledMacros.protein / divisor,
      carbs: scaledMacros.carbs / divisor,
      fat: scaledMacros.fat / divisor,
    }
  }, [macros, macroView, scaledMacros, inScaleMode, recipeServings, servings])

  const scaledIngredients = useMemo(() => {
    if (!recipe) return []
    const bdMap = {}
    for (const entry of (macros?.breakdown ?? [])) {
      if (entry.recipe_ingredient_id) bdMap[entry.recipe_ingredient_id] = entry
    }
    return (recipe.ingredients ?? []).map((ingredient, index) => ({
      ...ingredient,
      scaledAmount: formatScaledAmount(scaledAmounts[index]?.newAmount ?? Number(ingredient.amount)),
      displayName:
        ingredient.ingredient_id && ingredientMap[ingredient.ingredient_id]
          ? ingredientMap[ingredient.ingredient_id]
          : ingredient.name,
      linkedToDb: Boolean(ingredient.ingredient_id),
      breakdown: bdMap[ingredient.id] ?? null,
    }))
  }, [recipe, scaledAmounts, ingredientMap, macros])

  // Scale mode: the scaled amounts overwrite the recipe. Servings are not touched, so per-serving
  // macros scale along with the total.
  const handleSaveScale = async () => {
    if (!recipe || !scaleChangesRecipe) return
    setSavingScale(true)
    try {
      const scaledIngs = (recipe.ingredients ?? []).map((ing, index) => ({
        ...ing,
        amount: scaledAmounts[index].newAmount,
      }))
      const updated = await updateRecipe(id, { ingredients: scaledIngs })
      setRecipe(updated)
      setScale(1)
      setBoxDraft(null)
      refreshMacros()
    } catch (err) {
      console.error('Failed to save scaled recipe:', err)
      window.alert('Failed to save scaled recipe.')
    } finally {
      setSavingScale(false)
    }
  }

  // Per-serving mode: persist only the serving count. Ingredient amounts are untouched —
  // the same dish, cut into more or fewer portions, so per-serving macros shift.
  const handleSaveServings = async () => {
    if (!recipe || servings === recipe.servings || !servingsAreWhole) return
    setSavingScale(true)
    try {
      const updated = await updateRecipe(id, { servings })
      setRecipe(updated)
      setServings(updated.servings)
      refreshMacros()
    } catch (err) {
      console.error('Failed to save servings:', err)
      window.alert('Failed to save servings.')
    } finally {
      setSavingScale(false)
    }
  }

  const handleEnterEdit = () => {
    setDraft(recipeToDraft(recipe, ingredientMap))
    setOpenIngredientSearchId(null)
    setTagInput('')
    setSaveError('')
    setEditing(true)
  }

  const handleRatingChange = async (newRating) => {
    setRecipe((r) => ({ ...r, rating: newRating || null }))
    try {
      await updateRecipe(id, { rating: newRating || null })
    } catch {
      // revert
      setRecipe((r) => ({ ...r, rating: recipe?.rating ?? null }))
    }
  }

  const handleCancelEdit = () => {
    setEditing(false)
    setDraft(null)
    setOpenIngredientSearchId(null)
    setSaveError('')
  }

  const handleAssistApplied = (updated) => {
    setRecipe(updated)
    setServings(updated?.servings ?? 1)
    setScale(1)
    refreshMacros()
  }

  const handleSaveEdit = async () => {
    setSaving(true)
    setSaveError('')

    const payload = {
      title: draft.title.trim(),
      servings: Number(draft.servings) || 1,
      tags: draft.tags,
      notes: draft.notes.trim() || null,
      instructions: draft.instructions.trim() || null,
      source_url: draft.source_url.trim() || null,
      cookbook: draft.cookbook.trim() || null,
      ingredients: draft.ingredients
        .filter((ing) => ing.name.trim() || ing.amount || ing.unit.trim())
        .map((ing) => ({
          id: ing.id,
          name: ing.name.trim(),
          amount: Number(ing.amount) || 0,
          unit: ing.unit.trim(),
          ingredient_id: ing.ingredient_id ?? null,
          group_name: (ing.group_name || '').trim() || null,
        })),
    }

    try {
      const updated = await updateRecipe(id, payload)
      setRecipe(updated)
      setServings(updated?.servings ?? 1)
      setScale(1)
      setEditing(false)
      setDraft(null)
      refreshMacros()
    } catch (requestError) {
      setSaveError(requestError instanceof Error ? requestError.message : 'Failed to save recipe.')
    } finally {
      setSaving(false)
    }
  }

  const setDraftField = (field, value) => {
    setDraft((current) => ({ ...current, [field]: value }))
  }

  const updateDraftIngredient = (ingId, field, value) => {
    setDraft((current) => ({
      ...current,
      ingredients: current.ingredients.map((ing) =>
        ing.id === ingId ? { ...ing, [field]: value } : ing,
      ),
    }))
  }

  const [dragIngredientId, setDragIngredientId] = useState(null)
  const [dropTarget, setDropTarget] = useState(null) // { id, position: 'before' | 'after' }

  const unlinkedCount = draft ? draft.ingredients.filter(isUnlinked).length : 0

  // Contiguous runs of the draft list: { name (null = ungrouped), start, items }.
  const draftSections = useMemo(() => {
    const sections = []
    ;(draft?.ingredients ?? []).forEach((ing, index) => {
      const name = ing.group_name ?? null
      const last = sections[sections.length - 1]
      if (last && last.name === name) last.items.push(ing)
      else sections.push({ name, start: index, items: [ing] })
    })
    return sections
  }, [draft])

  // Moves an ingredient one row up/down (direction -1 or 1). Swapping past a row from a
  // different section adopts that section's group_name — otherwise crossing a boundary
  // would strand the moved row in a second, disconnected run of its old section (the same
  // display bug as an AI-added ingredient landing in the wrong spot).
  const moveDraftIngredient = (index, direction) => {
    setDraft((current) => {
      const rows = [...current.ingredients]
      const targetIndex = index + direction
      if (targetIndex < 0 || targetIndex >= rows.length) return current

      const moved = rows[index]
      const other = rows[targetIndex]
      const movedGroup = moved.group_name ?? null
      const otherGroup = other.group_name ?? null

      rows[index] = other
      rows[targetIndex] = movedGroup === otherGroup ? moved : { ...moved, group_name: otherGroup }

      return { ...current, ingredients: rows }
    })
  }

  // Drag-and-drop reorder. Dropping before/after a row puts the dragged row there and, like the
  // arrow buttons, adopts that row's section.
  const dropDraftIngredient = (dragId, targetId, position) => {
    if (!dragId || dragId === targetId) return
    setDraft((current) => {
      const rows = [...current.ingredients]
      const from = rows.findIndex((r) => r.id === dragId)
      if (from === -1) return current
      const [moved] = rows.splice(from, 1)
      const to = rows.findIndex((r) => r.id === targetId)
      if (to === -1) return current
      const target = rows[to]
      rows.splice(position === 'after' ? to + 1 : to, 0, { ...moved, group_name: target.group_name ?? null })
      return { ...current, ingredients: rows }
    })
  }

  const endIngredientDrag = () => {
    setDragIngredientId(null)
    setDropTarget(null)
  }

  // Rename a section: applies to the row at startIndex and every contiguous row below it that
  // shares the same group_name. A cleared name stays '' (still a section, so the header doesn't
  // vanish mid-edit); handleSaveEdit and groupIngredients normalize blank -> null.
  const renameDraftSection = (startIndex, value) => {
    setDraft((current) => {
      const rows = [...current.ingredients]
      const original = rows[startIndex]?.group_name ?? null
      for (let i = startIndex; i < rows.length; i += 1) {
        if (i > startIndex && (rows[i].group_name ?? null) !== original) break
        rows[i] = { ...rows[i], group_name: value }
      }
      return { ...current, ingredients: rows }
    })
  }

  // Dissolves a section: its rows stay put but become ungrouped.
  const ungroupDraftSection = (startIndex) => {
    setDraft((current) => {
      const rows = [...current.ingredients]
      const original = rows[startIndex]?.group_name ?? null
      for (let i = startIndex; i < rows.length && (rows[i].group_name ?? null) === original; i += 1) {
        rows[i] = { ...rows[i], group_name: null }
      }
      return { ...current, ingredients: rows }
    })
  }

  // Inserts a blank row right after `index` in the given section (null = ungrouped).
  const insertDraftIngredient = (index, groupName) => {
    setDraft((current) => {
      const rows = [...current.ingredients]
      rows.splice(index + 1, 0, makeDraftIngredient({ group_name: groupName }))
      return { ...current, ingredients: rows }
    })
  }

  const addTag = (value) => {
    const normalized = value.trim()
    if (!normalized) return
    setDraft((current) => {
      if (current.tags.some((t) => t.toLowerCase() === normalized.toLowerCase())) return current
      return { ...current, tags: [...current.tags, normalized] }
    })
    setTagInput('')
  }

  const removeTag = (tag) => {
    setDraft((current) => ({ ...current, tags: current.tags.filter((t) => t !== tag) }))
  }

  const handleSuggestTags = async () => {
    setSuggestingTags(true)
    try {
      const ingredientsText = (draft.ingredients ?? [])
        .map((i) => [i.amount, i.unit, i.name].filter(Boolean).join(' '))
        .join('\n')
      const suggested = await suggestTags({
        recipeName: draft.title,
        ingredients: ingredientsText,
        instructions: draft.instructions || '',
      })
      const existing = new Set(draft.tags)
      const toAdd = suggested.filter((t) => !existing.has(t))
      if (toAdd.length > 0) {
        setDraft((current) => ({ ...current, tags: [...current.tags, ...toAdd] }))
      }
    } catch {
      // silently fail — user can add tags manually
    } finally {
      setSuggestingTags(false)
    }
  }

  if (loading) {
    return (
      <section className="mx-auto w-full max-w-4xl">
        <div className="rounded border border-theme bg-mise-900 p-6 text-mise-500">
          Loading recipe...
        </div>
      </section>
    )
  }

  if (error || !recipe) {
    return (
      <section className="mx-auto w-full max-w-4xl">
        <div className="rounded border border-theme bg-mise-900 p-6">
          <h1 className="text-2xl font-semibold tracking-tight text-mise-300">Recipe unavailable</h1>
          <p className="mt-2 text-mise-500">{error || 'The recipe you requested does not exist.'}</p>
        </div>
      </section>
    )
  }

  const tags = Array.isArray(recipe.tags) ? recipe.tags : []
  const steps = Array.isArray(recipe.steps) ? recipe.steps : []
  const surpriseRecipeIds = location.state?.surpriseRecipeIds
  const otherSurpriseRecipeIds = surpriseRecipeIds?.filter((recipeId) => recipeId !== recipe.id)

  const handleSurpriseAgain = () => {
    if (!otherSurpriseRecipeIds?.length) return
    const nextId = otherSurpriseRecipeIds[Math.floor(Math.random() * otherSurpriseRecipeIds.length)]
    navigate(`/recipe/${nextId}`, { replace: true, state: { surpriseRecipeIds } })
    window.scrollTo(0, 0)
  }

  const handleDuplicateRecipe = async () => {
    if (duplicating) return
    setDuplicating(true)
    try {
      const copy = await duplicateRecipe(id)
      navigate(`/recipe/${copy.id}`, { state: { autoEdit: true } })
    } catch (err) {
      console.error('Failed to duplicate recipe:', err)
      window.alert('Failed to duplicate recipe. Please try again.')
    } finally {
      setDuplicating(false)
    }
  }

  const handleDeleteRecipe = async () => {
    if (!window.confirm('Delete this recipe?')) {
      return
    }

    try {
      await deleteRecipe(id)
      navigate('/')
    } catch (err) {
      console.error('Failed to delete recipe:', err)
      window.alert('Failed to delete recipe. Please try again.')
    }
  }

  const handleShareRecipeLink = async () => {
    try {
      const shareUrl = `${window.location.origin}/share/recipe/${id}`
      await navigator.clipboard.writeText(shareUrl)
      setCopyConfirmationVisible(true)

      if (copyConfirmationTimerRef.current) {
        window.clearTimeout(copyConfirmationTimerRef.current)
      }

      copyConfirmationTimerRef.current = window.setTimeout(() => {
        setCopyConfirmationVisible(false)
      }, 2000)
    } catch (err) {
      console.error('Failed to copy recipe link:', err)
      window.alert('Failed to copy recipe link. Please try again.')
    }
  }

  return (
    <>
    {cookMode && (
      <CookMode
        recipe={recipe}
        scaledIngredients={scaledIngredients}
        steps={steps}
        onExit={() => setCookMode(false)}
      />
    )}
    <AiAssistPanel
      key={id}
      recipeId={id}
      recipe={recipe}
      open={assistOpen}
      onClose={() => setAssistOpen(false)}
      onApplied={handleAssistApplied}
    />
    <section className="mx-auto w-full max-w-5xl">
      {/* On a phone the toolbar wraps (Cook on its own row) and scrolls away; from sm up it is one sticky row. */}
      <div className="sm:sticky sm:top-16 lg:top-0 z-20 -mx-4 lg:-mx-8 px-4 lg:px-8 py-3 bg-mise-950/95 backdrop-blur border-b border-mise-800 flex flex-wrap items-center justify-start gap-2 sm:flex-nowrap sm:justify-end sm:overflow-x-auto sm:whitespace-nowrap">
        {editing ? (
          <>
            {saveError && (
              <span className="text-xs text-rose-400">{saveError}</span>
            )}
            <button
              type="button"
              onClick={handleCancelEdit}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded border border-mise-800 px-3 py-2 text-sm font-medium text-mise-400 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveEdit}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded bg-ember px-3 py-2 text-sm font-semibold text-mise-950 transition hover:bg-ember-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setCookMode(true)}
              className={cookBtnCls}
            >
              <ChefHat size={16} aria-hidden="true" />
              Cook
            </button>
            <button
              type="button"
              disabled={addingToMealPlan}
              onClick={async () => {
                if (addingToMealPlan) return
                const numId = Number(id)
                if (mealPlanRecipeIds.has(numId)) {
                  const item = mealPlanItems.find((i) => i.recipe_id === numId)
                  if (item) try { await removeFromMealPlan(item.id) } catch { /* ignore */ }
                } else {
                  setAddingToMealPlan(true)
                  try { await addToMealPlan(numId) } catch { /* ignore */ } finally { setAddingToMealPlan(false) }
                }
              }}
              aria-label={mealPlanRecipeIds.has(Number(id)) ? 'Remove from meal plan' : 'Add to meal plan'}
              title={mealPlanRecipeIds.has(Number(id)) ? 'Remove from meal plan' : 'Add to meal plan'}
              className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded border px-2.5 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember disabled:opacity-50 sm:min-h-0 sm:min-w-0 ${mealPlanRecipeIds.has(Number(id)) ? 'border-ember/40 text-ember hover:border-rose-700 hover:text-rose-400' : 'border-mise-800 text-mise-400 hover:border-mise-700 hover:text-mise-300'}`}
            >
              {mealPlanRecipeIds.has(Number(id)) ? <CalendarCheck size={14} /> : <CalendarPlus size={14} />}
              <span className="hidden xl:inline">
                {mealPlanRecipeIds.has(Number(id)) ? 'On Meal Plan' : 'Meal Plan'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setAssistOpen(true)}
              aria-label="Open recipe assistant"
              className={toolbarBtnCls}
            >
              <Sparkles size={14} />
              <span className="hidden xl:inline">Assist</span>
            </button>
            <button
              type="button"
              onClick={handleEnterEdit}
              aria-label="Edit recipe"
              className={toolbarBtnCls}
            >
              <Pencil size={14} />
              <span className="hidden xl:inline">Edit</span>
            </button>
            <button
              type="button"
              onClick={handleDuplicateRecipe}
              disabled={duplicating}
              aria-label="Duplicate recipe"
              className={`${toolbarBtnCls} disabled:opacity-50`}
            >
              <Copy size={14} />
              <span className="hidden xl:inline">{duplicating ? 'Duplicating…' : 'Duplicate'}</span>
            </button>
            <a
              href={`${API_BASE_URL}/recipes/${encodeURIComponent(id)}/export`}
              download
              aria-label="Export recipe as markdown"
              className={toolbarBtnCls}
            >
              <Download size={14} />
              <span className="hidden xl:inline">Export</span>
            </a>
            <button
              type="button"
              onClick={handleShareRecipeLink}
              title="Copy MacroFactor import link"
              aria-label="Copy MacroFactor import link"
              className={`${toolbarBtnCls} bg-mise-950/80`}
            >
              <Share2 size={14} />
              <span className="hidden xl:inline">Share to MacroFactor</span>
            </button>
            <span
              aria-live="polite"
              className={`hidden xl:inline text-xs text-mise-500 transition-opacity duration-300 ${copyConfirmationVisible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
            >
              Link copied!
            </span>
          </>
        )}
      </div>

      <header className="mt-6">
        {!editing && otherSurpriseRecipeIds && (
          <button
            type="button"
            onClick={handleSurpriseAgain}
            disabled={otherSurpriseRecipeIds.length === 0}
            title={otherSurpriseRecipeIds.length === 0 ? 'Add another recipe to shuffle again' : undefined}
            className="mb-4 inline-flex items-center gap-2 rounded border border-ember px-3 py-2 text-sm font-medium text-ember transition hover:bg-ember/10 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
          >
            <Shuffle size={15} aria-hidden="true" />
            Surprise
          </button>
        )}
        {editing ? (
          <>
            <input
              type="text"
              value={draft.title}
              onChange={(e) => setDraftField('title', e.target.value)}
              placeholder="Recipe title"
              className="font-display w-full rounded border border-mise-800 bg-mise-950 px-3 py-2 text-3xl font-semibold text-mise-300 placeholder:text-mise-500 focus:border-mise-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ember"
            />

            <div className="mt-3">
              <div className="rounded border border-mise-800 bg-mise-950 p-3">
                <div className="flex flex-wrap gap-2">
                  {draft.tags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1.5 rounded border border-mise-800 bg-mise-800/60 px-2.5 py-1 text-xs font-medium text-mise-300"
                    >
                      {tag}
                      <button
                        type="button"
                        onClick={() => removeTag(tag)}
                        aria-label={`Remove tag ${tag}`}
                        className="text-mise-500 transition hover:text-mise-300 focus-visible:outline-none"
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="mt-2 flex gap-2">
                  <input
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addTag(tagInput)
                      }
                    }}
                    placeholder="Add a tag"
                    className={inputCls}
                  />
                  <button
                    type="button"
                    onClick={() => addTag(tagInput)}
                    className="rounded border border-mise-800 px-3 py-2 text-sm text-mise-300 transition hover:border-mise-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={handleSuggestTags}
                    disabled={suggestingTags}
                    className="shrink-0 rounded border border-mise-700 px-3 py-2 text-sm text-mise-400 transition hover:border-mise-600 hover:text-mise-300 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                  >
                    {suggestingTags ? 'Suggesting…' : '✦ Suggest'}
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-4 flex items-center gap-3">
              <label className="text-sm text-mise-500">Servings</label>
              <input
                type="number"
                min="1"
                value={draft.servings}
                onChange={(e) => setDraftField('servings', e.target.value)}
                className="w-24 rounded border border-mise-800 bg-mise-950 px-3 py-1.5 text-sm text-mise-300 focus:border-mise-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ember"
              />
            </div>

            <StarRating value={recipe.rating || 0} onChange={handleRatingChange} />
          </>
        ) : (
          <div className="md:grid md:grid-cols-[minmax(0,1fr)_300px] md:items-start md:gap-8">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h1 className="font-display text-3xl font-semibold text-mise-300">{recipe.title}</h1>
                <StarRating value={recipe.rating || 0} onChange={handleRatingChange} className="" />
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                {tags.map((tag) => (
                  <span
                    key={`${recipe.id}-${tag}`}
                    className="rounded border border-theme bg-mise-800/40 px-2.5 py-1 text-xs font-medium text-mise-500"
                  >
                    {tag}
                  </span>
                ))}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-mise-500">
                <span>Servings: {recipe.servings}</span>
                {recipe.cookbook && (
                  <>
                    <span className="text-mise-700" aria-hidden="true">·</span>
                    <span>{recipe.cookbook}</span>
                  </>
                )}
                {recipe.source_url && (
                  <>
                    <span className="text-mise-700" aria-hidden="true">·</span>
                    <a
                      href={recipe.source_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-ember hover:underline"
                      title={recipe.source_url}
                    >
                      {(() => { try { return new URL(recipe.source_url).hostname.replace(/^www\./, '') } catch { return recipe.source_url } })()}
                      <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                    </a>
                  </>
                )}
              </div>

              {displayMacros && (
                <div className="mt-6 rounded border border-theme bg-mise-900 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-6">
                      {[
                        { label: 'Calories', value: displayMacros.calories, unit: '' },
                        { label: 'Protein', value: displayMacros.protein, unit: 'g' },
                        { label: 'Carbs', value: displayMacros.carbs, unit: 'g' },
                        { label: 'Fat', value: displayMacros.fat, unit: 'g' },
                      ].map(({ label, value, unit }) => (
                        <div key={label}>
                          <p className="text-base font-semibold text-mise-300">
                            {Math.round(value)}{unit}
                          </p>
                          <p className="text-xs text-mise-500">{label}</p>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center rounded border border-mise-800 text-xs font-medium">
                      {[
                        { value: 'per-serving', label: 'Per Serving' },
                        { value: 'total', label: 'Total' },
                      ].map(({ value, label }) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setMacroView(value)}
                          className={[
                            'min-h-11 px-3 py-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember first:rounded-l last:rounded-r sm:min-h-0',
                            macroView === value ? 'bg-mise-800 text-mise-300' : 'text-mise-500 hover:text-mise-300',
                          ].join(' ')}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <div className="mt-6 rounded border border-theme bg-mise-900 px-4 py-3">
                {/* On a phone this panel starts collapsed so the ingredients are on the first screen. */}
                <button
                  type="button"
                  onClick={() => setShowScaling((v) => !v)}
                  aria-expanded={showScaling}
                  className="flex min-h-11 w-full items-center justify-between gap-3 rounded text-left text-sm text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember sm:hidden"
                >
                  <span>
                    Servings &amp; scaling
                    <span className="ml-2 text-mise-500">
                      {inScaleMode ? `×${formatDecimal(scale)}` : `${formatDecimal(servings)} servings`}
                    </span>
                  </span>
                  {showScaling ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
                </button>
                <div className={`${showScaling ? 'mt-2' : 'hidden'} sm:mt-0 sm:block`}>
                {/* This card shares a row with the hero image, so on a mid-width screen the mode picker and the
                    stepper don't fit side by side: let them wrap instead of spilling out of the card. */}
                <div className="flex w-full flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-2">
                  <div className="flex items-center gap-4" role="radiogroup" aria-label="Serving mode">
                    {[
                      { value: 'per-serving', label: 'Portions' },
                      { value: 'scale', label: 'Scale Recipe' },
                    ].map(({ value, label }) => (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={mode === value}
                        onClick={() => handleModeChange(value)}
                        className="flex min-h-11 items-center gap-1.5 whitespace-nowrap text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember sm:min-h-0"
                      >
                        <span
                          className={[
                            'flex h-4 w-4 items-center justify-center rounded-sm border text-[10px] font-bold',
                            mode === value
                              ? 'border-ember bg-ember text-white'
                              : 'border-mise-700 text-transparent',
                          ].join(' ')}
                          aria-hidden="true"
                        >
                          ✓
                        </span>
                        <span className={mode === value ? 'text-mise-300' : 'text-mise-500'}>{label}</span>
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 border-t border-theme pt-3 sm:border-t-0 sm:pt-0">
                    <button
                      type="button"
                      onClick={() => stepBox(-1)}
                      disabled={boxValue <= 1}
                      className="h-11 w-11 rounded border border-mise-800 text-base text-mise-300 transition hover:border-mise-700 hover:text-white disabled:opacity-40 disabled:hover:border-mise-800 disabled:hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember sm:h-7 sm:w-7"
                      aria-label={inScaleMode ? 'Decrease scaling' : 'Decrease servings'}
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true" className="mx-auto"><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    </button>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={inScaleMode ? 'Scaling' : 'Servings'}
                      aria-invalid={boxDraft !== null && parseDecimal(boxDraft) === null}
                      value={boxDraft ?? formatDecimal(boxValue)}
                      onChange={handleBoxInput}
                      onFocus={(e) => e.target.select()}
                      onBlur={() => setBoxDraft(null)}
                      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                      className="h-11 w-14 rounded border border-mise-800 bg-mise-950 text-center sm:h-7 text-sm font-semibold text-mise-300 focus:border-mise-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ember aria-[invalid=true]:border-rose-500/60"
                    />
                    <button
                      type="button"
                      onClick={() => stepBox(1)}
                      className="h-11 w-11 rounded border border-mise-800 text-base text-mise-300 transition hover:border-mise-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember sm:h-7 sm:w-7"
                      aria-label={inScaleMode ? 'Increase scaling' : 'Increase servings'}
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true" className="mx-auto"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    </button>
                    <p className="whitespace-nowrap text-xs text-mise-500">{inScaleMode ? 'scaling' : 'servings'}</p>
                  </div>

                  {(inScaleMode ? scaleChangesRecipe : servings !== recipe.servings && servingsAreWhole) && (
                    <button
                      type="button"
                      onClick={mode === 'scale' ? handleSaveScale : handleSaveServings}
                      disabled={savingScale}
                      className="rounded border border-mise-700 bg-mise-800/60 px-3 py-1.5 text-xs font-medium text-mise-300 transition hover:border-mise-600 hover:bg-mise-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember sm:ml-2"
                    >
                      {savingScale
                        ? 'Saving…'
                        : inScaleMode
                          ? `Rescale recipe ×${formatDecimal(scale)}`
                          : `Save as ${servings} servings`}
                    </button>
                  )}
                </div>
                {inScaleMode && scaleChangesRecipe && scaledMacros && macros?.matched_count > 0 && (
                  <p className="mt-2.5 text-xs text-mise-400" aria-live="polite">
                    {Math.round(macros.total.calories / recipeServings)} → {Math.round(scaledMacros.calories / recipeServings)} kcal per serving
                    {' · '}
                    {Math.round(macros.total.calories)} → {Math.round(scaledMacros.calories)} total
                  </p>
                )}
                <p className="mt-2.5 text-[11px] leading-snug text-mise-600">
                  {inScaleMode
                    ? `Multiplies every ingredient amount. Servings stay at ${recipe.servings}, so calories and macros per serving scale too. Rescale saves the new amounts over this recipe.`
                    : 'Splits the recipe into more or fewer portions. Ingredient amounts don’t change, only the per-serving macros.'}
                  {!inScaleMode && !servingsAreWhole && ' Fractional servings are for viewing only; saving needs a whole number.'}
                </p>
                </div>
              </div>
            </div>

            {/* With no image there's nothing to show (and no hover to reveal the upload buttons on a phone),
                so don't spend a screen of space on an empty box below md. */}
            <div className={`mt-6 md:mt-0 ${resolveUploadUrl(recipe.image_url) ? '' : 'hidden md:block'}`}>
              <RecipeHeroImage
                recipeId={recipe.id}
                imageUrl={recipe.image_url}
                onImageChange={(url) => setRecipe((r) => ({ ...r, image_url: url }))}
              />
            </div>
          </div>
        )}
      </header>

      {editing ? (
        <div className="mt-6 space-y-6">
          {/* Ingredients editor */}
          <section className="rounded border border-theme bg-mise-900 p-4">
            <div className="mb-4 flex items-baseline gap-3">
              <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Ingredients</h2>
              {unlinkedCount > 0 && (
                <span className="text-[11px] text-mise-400">
                  {unlinkedCount} of {draft.ingredients.filter((i) => i.name.trim()).length} not linked
                </span>
              )}
            </div>
            <div className="space-y-5">
              {draftSections.map((section) => (
                <div key={section.items[0].id}>
                  {section.name !== null && (
                    <div
                      className={`mb-2 flex items-center gap-2 rounded ${dropTarget?.id === section.items[0].id && dropTarget.position === 'before' ? 'ring-2 ring-ember' : ''}`}
                      onDragOver={(e) => {
                        if (!dragIngredientId) return
                        e.preventDefault()
                        setDropTarget({ id: section.items[0].id, position: 'before' })
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        dropDraftIngredient(dragIngredientId, section.items[0].id, 'before')
                        endIngredientDrag()
                      }}
                    >
                      <input
                        type="text"
                        aria-label="Section name"
                        value={section.name}
                        onChange={(e) => renameDraftSection(section.start, e.target.value)}
                        placeholder="Section name, e.g. Marinade"
                        className={`${inputRowCls} min-w-0 flex-1 text-xs font-medium uppercase tracking-wider`}
                      />
                      <button
                        type="button"
                        onClick={() => ungroupDraftSection(section.start)}
                        className="shrink-0 text-[11px] text-mise-500 transition hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                      >
                        Ungroup
                      </button>
                    </div>
                  )}
                  <div className={section.name !== null ? 'ml-3 space-y-2 border-l-2 border-mise-700 pl-3' : 'space-y-2'}>
                    {section.items.map((ing, offset) => {
                      const index = section.start + offset
                      return (
                        <div
                          key={ing.id}
                          onDragOver={(e) => {
                            if (!dragIngredientId) return
                            e.preventDefault()
                            const rect = e.currentTarget.getBoundingClientRect()
                            const position = e.clientY > rect.top + rect.height / 2 ? 'after' : 'before'
                            if (dropTarget?.id !== ing.id || dropTarget.position !== position) setDropTarget({ id: ing.id, position })
                          }}
                          onDrop={(e) => {
                            e.preventDefault()
                            dropDraftIngredient(dragIngredientId, ing.id, dropTarget?.id === ing.id ? dropTarget.position : 'before')
                            endIngredientDrag()
                          }}
                          className={`rounded border border-theme bg-mise-950/50 p-2 ${isUnlinked(ing) ? 'border-l-2 !border-l-ember' : ''} ${dragIngredientId === ing.id ? 'opacity-40' : ''} ${dropTarget?.id === ing.id && dragIngredientId !== ing.id ? (dropTarget.position === 'before' ? '!border-t-2 !border-t-ember' : '!border-b-2 !border-b-ember') : ''}`}
                        >
                          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                            <span
                              draggable
                              onDragStart={(e) => {
                                e.dataTransfer.effectAllowed = 'move'
                                e.dataTransfer.setData('text/plain', ing.id)
                                const row = e.currentTarget.closest('[class*="rounded border"]')
                                if (row) e.dataTransfer.setDragImage(row, 16, 16)
                                setDragIngredientId(ing.id)
                              }}
                              onDragEnd={endIngredientDrag}
                              title="Drag to reorder or move between sections"
                              aria-hidden="true"
                              className="flex shrink-0 cursor-grab touch-none items-center p-1 text-mise-500 hover:text-mise-300 active:cursor-grabbing"
                            >
                              <GripVertical size={15} />
                            </span>
                            <label htmlFor={`edit-ing-amount-${ing.id}`} className="sr-only">Amount</label>
                            <input
                              id={`edit-ing-amount-${ing.id}`}
                              type="text"
                              inputMode="decimal"
                              value={ing.amount}
                              onChange={(e) => updateDraftIngredient(ing.id, 'amount', e.target.value)}
                              placeholder="Amt"
                              className={`${inputRowCls} w-16 min-w-0 flex-1 sm:w-20 sm:flex-none sm:shrink-0`}
                            />
                            <label htmlFor={`edit-ing-unit-${ing.id}`} className="sr-only">Unit</label>
                            <input
                              id={`edit-ing-unit-${ing.id}`}
                              type="text"
                              value={ing.unit}
                              onChange={(e) => updateDraftIngredient(ing.id, 'unit', e.target.value)}
                              placeholder="Unit"
                              className={`${inputRowCls} w-16 min-w-0 flex-1 sm:w-24 sm:flex-none sm:shrink-0`}
                            />
                            <label htmlFor={`edit-ing-name-${ing.id}`} className="sr-only">Ingredient {index + 1} name</label>
                            <input
                              id={`edit-ing-name-${ing.id}`}
                              type="text"
                              value={ing.name}
                              onChange={(e) => updateDraftIngredient(ing.id, 'name', e.target.value)}
                              onFocus={() => setOpenIngredientSearchId(ing.id)}
                              placeholder="Ingredient"
                              className={`${inputRowCls} order-last w-full basis-full sm:order-none sm:w-auto sm:basis-0 sm:min-w-0 sm:flex-1`}
                            />
                            {ing.name.trim() && (
                              <button
                                type="button"
                                onClick={() => setOpenIngredientSearchId(openIngredientSearchId === ing.id ? null : ing.id)}
                                aria-label={isUnlinked(ing) ? `Find database match for ingredient ${index + 1}` : `Change database match for ingredient ${index + 1}`}
                                title={isUnlinked(ing) ? 'Not linked: find a database match' : 'Linked: change match'}
                                className="flex shrink-0 items-center p-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                              >
                                <span className={`h-2 w-2 rounded-full ${isUnlinked(ing) ? 'bg-ember' : 'bg-mise-500'}`} />
                              </button>
                            )}
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => moveDraftIngredient(index, -1)}
                                disabled={index === 0}
                                aria-label={`Move ingredient ${index + 1} up`}
                                className="flex items-center justify-center p-1 text-mise-500 transition hover:text-mise-300 disabled:opacity-30 disabled:hover:text-mise-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                              >
                                <ChevronUp size={15} />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveDraftIngredient(index, 1)}
                                disabled={index === draft.ingredients.length - 1}
                                aria-label={`Move ingredient ${index + 1} down`}
                                className="flex items-center justify-center p-1 text-mise-500 transition hover:text-mise-300 disabled:opacity-30 disabled:hover:text-mise-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                              >
                                <ChevronDown size={15} />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft((current) => ({
                                    ...current,
                                    ingredients:
                                      current.ingredients.length === 1
                                        ? current.ingredients
                                        : current.ingredients.filter((i) => i.id !== ing.id),
                                  }))
                                }
                                aria-label={`Remove ingredient ${index + 1}`}
                                className="flex items-center justify-center p-1 text-rose-400 transition hover:text-rose-300 focus-visible:outline-none"
                              >
                                <X size={15} />
                              </button>
                            </div>
                          </div>
                          {openIngredientSearchId === ing.id && (
                            <div className="mt-2">
                              <IngredientSearchPanel
                                ingredientName={ing.name}
                                onClose={() => setOpenIngredientSearchId(null)}
                                onSelect={(savedIngredient) => {
                                  setDraft((current) => ({
                                    ...current,
                                    ingredients: current.ingredients.map((item) => (
                                      item.id === ing.id
                                        ? { ...item, name: savedIngredient.name, ingredient_id: savedIngredient.id }
                                        : item
                                    )),
                                  }))
                                }}
                              />
                            </div>
                          )}
                        </div>
                      )
                    })}
                    {section.name !== null && (
                      <button
                        type="button"
                        onClick={() => insertDraftIngredient(section.start + section.items.length - 1, section.name)}
                        className="text-[11px] text-mise-400 transition hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                      >
                        + Add to {section.name.trim() || 'section'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => insertDraftIngredient(draft.ingredients.length - 1, null)}
                className="rounded border border-mise-800 px-3 py-1.5 text-sm text-mise-400 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
              >
                Add ingredient
              </button>
              <button
                type="button"
                onClick={() => insertDraftIngredient(draft.ingredients.length - 1, '')}
                className="rounded border border-mise-800 px-3 py-1.5 text-sm text-mise-400 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
              >
                Add section
              </button>
            </div>
          </section>

          {/* Notes editor */}
          <MarkdownField
            id="edit-notes"
            label="Notes"
            labelClassName="text-xs font-medium uppercase tracking-widest text-mise-500"
            value={draft.notes}
            onChange={(e) => setDraftField('notes', e.target.value)}
            rows={4}
            placeholder="Any prep, storage, or serving notes"
            textareaClassName={inputCls}
          />

          {/* Instructions editor */}
          <MarkdownField
            id="edit-instructions"
            label="Instructions"
            labelClassName="text-xs font-medium uppercase tracking-widest text-mise-500"
            value={draft.instructions}
            onChange={(e) => setDraftField('instructions', e.target.value)}
            rows={8}
            placeholder={'1. Step one\n2. Step two'}
            textareaClassName={inputCls}
          />

          {/* Source URL editor */}
          <div>
            <label className="mb-2 block text-xs font-medium uppercase tracking-widest text-mise-500" htmlFor="edit-source-url">
              Source URL
            </label>
            <input
              id="edit-source-url"
              type="url"
              value={draft.source_url}
              onChange={(e) => setDraftField('source_url', e.target.value)}
              placeholder="https://..."
              className={inputCls}
            />
          </div>

          {/* Cookbook editor */}
          <div>
            <label className="mb-2 block text-xs font-medium uppercase tracking-widest text-mise-500" htmlFor="edit-cookbook">
              Cookbook
            </label>
            <input
              id="edit-cookbook"
              type="text"
              list="edit-cookbook-suggestions"
              value={draft.cookbook}
              onChange={(e) => setDraftField('cookbook', e.target.value)}
              placeholder="e.g. Salt Fat Acid Heat"
              className={inputCls}
              autoComplete="off"
            />
            <datalist id="edit-cookbook-suggestions">
              {cookbooks.map((c) => <option key={c} value={c} />)}
            </datalist>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-6 flex flex-col gap-6">
            <section className="rounded border border-theme bg-mise-900 p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Ingredients</h2>
                <span className="text-[11px] text-mise-600">{scaledIngredients.length} items</span>
              </div>
              {(() => {
                const canCollapse = scaledIngredients.length > INGREDIENT_COLLAPSE_THRESHOLD
                const expanded = showAllIngredients || !canCollapse
                const visible = expanded
                  ? scaledIngredients
                  : scaledIngredients.slice(0, INGREDIENT_COLLAPSE_THRESHOLD)
                return (
                  <>
                    <div className="mt-4 space-y-3">
                      {groupIngredients(visible).map((section, si) => (
                        <div key={`${section.name ?? "ungrouped"}-${si}`}>
                          {section.name && (
                            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.15em] text-mise-500">
                              {section.name}
                            </h3>
                          )}
                          <ul className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
                            {section.items.map((ingredient) => {
                              const bd = ingredient.breakdown
                              const macroLine = bd
                                ? bd.matched
                                  ? `Cal: ${Math.round(bd.calories)}  P: ${Math.round(bd.protein)}g  F: ${Math.round(bd.fat)}g  C: ${Math.round(bd.carbs)}g`
                                  : (bd.note ?? '—')
                                : null
                              return (
                                <li
                                  key={ingredient.id}
                                  className="flex h-[4.5rem] items-start justify-between gap-3 rounded border border-theme bg-mise-950/50 px-2.5 py-1.5"
                                >
                                  <div className="flex h-full min-w-0 flex-col">
                                    <div
                                      className="line-clamp-2 text-sm leading-5 text-mise-400"
                                      title={toTitleCase(ingredient.displayName)}
                                    >
                                      {toTitleCase(ingredient.displayName)}
                                      {!ingredient.linkedToDb && (
                                        <span className="ml-1 text-[10px] opacity-40" title="Not linked to ingredient database">🔴</span>
                                      )}
                                    </div>
                                    {macroLine !== null && (
                                      <p className="mt-auto truncate text-[10px] leading-[15px] text-mise-600" title={macroLine}>{macroLine}</p>
                                    )}
                                  </div>
                                  <span className="shrink-0 text-xs font-medium leading-5 text-mise-300">
                                    {ingredient.scaledAmount} {ingredient.unit}
                                  </span>
                                </li>
                              )
                            })}
                          </ul>
                        </div>
                      ))}
                    </div>
                    {canCollapse && (
                      <button
                        type="button"
                        onClick={() => setShowAllIngredients((v) => !v)}
                        className="mt-3 w-full rounded border border-mise-800 px-3 py-1.5 text-xs font-medium text-mise-400 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                      >
                        {expanded ? 'Show fewer' : `Show all ${scaledIngredients.length} ingredients`}
                      </button>
                    )}
                  </>
                )
              })()}
            </section>

            {recipe.instructions ? (
              <section className="rounded border border-theme bg-mise-900 p-4">
                <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Instructions</h2>
                <div className="mt-4"><MarkdownText text={recipe.instructions} /></div>
              </section>
            ) : steps.length > 0 ? (
              <section className="rounded border border-theme bg-mise-900 p-4">
                <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Steps</h2>
                <ol className="mt-4 space-y-3">
                  {steps.map((step, index) => (
                    <li key={step.id} className="rounded border border-theme bg-mise-950/50 px-4 py-3">
                      <p className="text-sm font-medium text-mise-500">Step {index + 1}</p>
                      <div className="mt-1 flex items-center gap-2">
                        <p className="text-base font-semibold text-mise-300">{step.title}</p>
                        {step.timer_seconds !== null && step.timer_seconds !== undefined && (
                          <span className="rounded border border-ember/40 bg-ember/20 px-2 py-0.5 text-xs font-medium text-ember">
                            {formatTimerLabel(step.timer_seconds)}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-sm text-mise-400">{step.content}</p>
                    </li>
                  ))}
                </ol>
              </section>
            ) : (
              <section className="rounded border border-dashed border-theme bg-mise-900/40 p-4">
                <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Instructions</h2>
                <p className="mt-4 text-sm text-mise-600">No instructions yet — use Edit to add them.</p>
              </section>
            )}

            {/* Notes come after the ingredients and method: they're reference, not what you need to start cooking. */}
            {recipe.notes && (
              <section className="rounded border border-theme bg-mise-900 p-4">
                <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Notes</h2>
                <div className="mt-3 text-sm"><MarkdownText text={recipe.notes} /></div>
              </section>
            )}
          </div>

          {similarRecipes.length > 0 && (
            <section className="mt-6 rounded border border-theme bg-mise-900 p-4">
              <h2 className="text-xs font-medium uppercase tracking-widest text-mise-500">Similar Recipes</h2>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {similarRecipes.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => navigate(`/recipe/${r.id}`)}
                    className="group flex flex-col overflow-hidden rounded border border-mise-800 bg-mise-950/50 text-left transition hover:border-mise-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                  >
                    <div className="relative h-20 w-full border-b border-mise-800 bg-mise-900" aria-hidden="true">
                      <RecipeImage
                        src={resolveUploadUrl(r.image_url)}
                        className="h-full w-full object-cover"
                        fallback={
                          <div className="absolute inset-0 flex items-center justify-center text-xl text-mise-600">
                            🍽️
                          </div>
                        }
                      />
                    </div>
                    <div className="p-2.5">
                      <p className="line-clamp-2 text-xs font-medium text-mise-300 transition group-hover:text-mise-200">
                        {r.title}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Destructive action lives on its own at the end of the page, away from the everyday toolbar. */}
          <div className="mt-10 border-t border-theme pt-6">
            <button
              type="button"
              onClick={handleDeleteRecipe}
              className="inline-flex min-h-11 items-center gap-2 rounded border border-rose-500/40 bg-transparent px-4 py-2 text-sm font-medium text-rose-700 transition hover:border-rose-400 hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 dark:text-rose-300 dark:hover:text-rose-200"
            >
              <Trash2 size={14} aria-hidden="true" />
              Delete recipe
            </button>
          </div>
        </>
      )}
    </section>
    </>
  )
}

export default RecipeDetail
