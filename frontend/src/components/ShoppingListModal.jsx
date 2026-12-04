import { useEffect, useId, useRef, useState } from 'react'
import { Check, ClipboardCopy, ExternalLink, Link2, Search, ShoppingCart, X } from 'lucide-react'
import { generateShoppingList, updateIngredient } from '../api/client.js'
import {
  SEND_TO_MISE_BOOKMARKLET,
  USERSCRIPT_PATH,
  WALMART_PICK_MESSAGE,
  guessPackageSize,
  isWalmartOrigin,
  openWalmartPicker,
  productTitle,
  walmartCartUrl,
  walmartProductUrl,
  walmartSearchUrl,
} from '../utils/walmart.js'

const smallButtonCls =
  'inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs text-mise-500 transition hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember'

// The server's 422 for a bad address reads "Value error, Paste a Walmart…".
function cleanError(err) {
  const message = err instanceof Error ? err.message : 'Could not save the link.'
  return message.replace(/^Value error,\s*/i, '')
}

const editorInputCls =
  'min-w-0 rounded border border-mise-800 bg-mise-950 px-2.5 py-1.5 text-xs text-mise-300 placeholder:text-mise-500 focus:border-mise-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ember'

function LinkEditor({ item, focusSize, onSaved, onCancel, onPick }) {
  const linked = Boolean(item.walmart_item_id)
  const [value, setValue] = useState('')
  const [size, setSize] = useState(item.walmart_package_size ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const inputId = useId()
  const sizeId = useId()

  // A linked row can change just the pack size, leaving the address blank.
  const sizeChanged = size.trim() !== (item.walmart_package_size ?? '')
  const canSave = value.trim() ? true : linked && sizeChanged

  const save = async (changes) => {
    setSaving(true)
    setError('')
    try {
      onSaved(await updateIngredient(item.ingredient_id, changes))
    } catch (err) {
      setError(cleanError(err))
      setSaving(false)
    }
  }

  const submit = () => {
    if (!canSave) return
    void save({
      ...(value.trim() ? { walmart_item_id: value } : {}),
      walmart_package_size: size,
    })
  }

  return (
    <form
      className="mt-2 flex flex-col gap-2"
      onSubmit={(e) => { e.preventDefault(); submit() }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } }}
    >
      <label htmlFor={inputId} className="text-xs text-mise-500">
        {linked
          ? `Paste a different Walmart product for ${item.name}, or leave blank to keep this one`
          : `Paste the Walmart product page address for ${item.name}`}
      </label>
      <input
        id={inputId}
        type="text"
        autoFocus={!focusSize}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="walmart.com/ip/…"
        autoComplete="off"
        className={editorInputCls}
      />
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={sizeId} className="text-xs text-mise-500">
            Pack size {item.amount && <span className="text-mise-600">(need {item.amount})</span>}
          </label>
          <input
            id={sizeId}
            type="text"
            autoFocus={focusSize}
            value={size}
            onChange={(e) => setSize(e.target.value)}
            placeholder="1 lb, 16 oz, 12 count"
            autoComplete="off"
            className={`${editorInputCls} w-40`}
          />
        </div>
        <span className="flex-1" />
        <button
          type="submit"
          disabled={saving || !canSave}
          className="rounded bg-ember px-3 py-1.5 text-xs font-semibold text-mise-950 transition hover:bg-ember-hover disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" onClick={onCancel} className={smallButtonCls}>Cancel</button>
      </div>
      <div className="flex flex-wrap gap-x-3">
        <button type="button" disabled={saving} onClick={onPick} className={smallButtonCls}>
          <Search size={12} aria-hidden="true" /> Pick on Walmart instead
        </button>
        {item.walmart_item_id && (
          <button type="button" disabled={saving} onClick={() => save({ walmart_item_id: '', walmart_package_size: '' })} className={smallButtonCls}>
            Remove link
          </button>
        )}
      </div>
      {error && <p className="text-xs text-rose-400">{error}</p>}
    </form>
  )
}

// React refuses javascript: URLs in href, so the bookmarklet's address is set on the element.
function BookmarkletLink() {
  const ref = useRef(null)
  useEffect(() => { ref.current?.setAttribute('href', SEND_TO_MISE_BOOKMARKLET) }, [])
  return (
    <a
      ref={ref}
      onClick={(e) => e.preventDefault()}
      className="inline-flex cursor-grab items-center rounded bg-ember px-2.5 py-1 text-xs font-semibold text-mise-950"
      title="Drag this to your bookmarks bar"
    >
      Send to Mise
    </a>
  )
}

function SetupHelp({ open, onToggle }) {
  return (
    <details open={open} onToggle={(e) => onToggle(e.currentTarget.open)} className="text-xs text-mise-500">
      <summary className="cursor-pointer select-none text-mise-400 hover:text-mise-300">
        Set up one-click linking
      </summary>
      <div className="mt-2 space-y-2 border-l-2 border-mise-800 pl-3">
        <p>
          Search opens Walmart in a window. Click into the product you want, then use <span className="text-mise-300">Send to Mise</span> to link it.
          Set that up once with either:
        </p>
        <p>
          <span className="text-mise-300">Userscript:</span> with Tampermonkey or Violentmonkey installed,{' '}
          <a href={USERSCRIPT_PATH} target="_blank" rel="noreferrer noopener" className="text-mise-300 underline underline-offset-2 hover:text-mise-200">
            install the Mise script
          </a>
          . A Send to Mise button then appears on product pages opened from here. In Chrome or Edge, also turn on
          “Allow User Scripts” in the extension’s details.
        </p>
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-mise-300">Or bookmark:</span> drag <BookmarkletLink /> to your bookmarks bar and click it on the product page.
        </p>
      </div>
    </details>
  )
}

// What the Walmart cart will get for a linked row, so the count is never a surprise at checkout.
function CartQuantity({ item, onSetSize }) {
  if (item.walmart_quantity != null) {
    return (
      <p className="mt-0.5 pl-[26px] text-xs text-mise-500">
        Cart: <span className="text-mise-300">{item.walmart_quantity} × {item.walmart_package_size}</span>
      </p>
    )
  }
  const reason = item.walmart_package_size
    ? `its pack size (${item.walmart_package_size}) doesn’t measure like ${item.amount || 'the recipe amount'}`
    : 'no pack size yet'
  return (
    <p className="mt-0.5 pl-[26px] text-xs text-amber-700 dark:text-amber-400">
      Cart: 1, {reason}. Check the quantity at checkout{item.amount ? ` (need ${item.amount})` : ''}.{' '}
      <button type="button" onClick={onSetSize} className="underline underline-offset-2 hover:text-mise-300">
        {item.walmart_package_size ? 'Change size' : 'Add size'}
      </button>
    </p>
  )
}

export default function ShoppingListModal({ items: initialItems, recipeIds, onClose }) {
  const [items, setItems] = useState(initialItems)
  const [editingIndex, setEditingIndex] = useState(null)
  // Opened from "Add size", so the editor starts in the pack size field.
  const [editingSize, setEditingSize] = useState(false)
  // The ingredient waiting for a product from the Walmart popup: { ingredientId, name }.
  const [picking, setPicking] = useState(null)
  const [notice, setNotice] = useState(null) // { ingredientId, text, error }
  const [showSetup, setShowSetup] = useState(false)
  const [copied, setCopied] = useState(false)
  // Rows unchecked as "already have it", by index. Only for this list; it resets on reopen.
  const [skipped, setSkipped] = useState(() => new Set())
  const titleId = useId()
  const timerRef = useRef(null)
  const pickerRef = useRef(null)
  // The message listener is registered once, so it reads the current target from a ref.
  const pickingRef = useRef(null)
  useEffect(() => { pickingRef.current = picking }, [picking])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [onClose])

  // The pack count is worked out by the server, so a changed link or size reloads the list.
  // The rows keep their order (they're sorted by text, which doesn't change), so the
  // unchecked rows stay unchecked.
  const recipeIdsRef = useRef(recipeIds)
  const handleSaved = async (ingredientId, updated) => {
    setItems((current) => current.map((item) => (item.ingredient_id === ingredientId
      ? { ...item, walmart_item_id: updated.walmart_item_id ?? null, walmart_package_size: updated.walmart_package_size ?? null, walmart_quantity: null }
      : item)))
    setEditingIndex(null)
    if (!recipeIdsRef.current?.length) return
    try {
      setItems(await generateShoppingList(recipeIdsRef.current))
    } catch {
      // Keep the rows as they are; the counts refresh next time the list is opened.
    }
  }

  // A product sent back from the Walmart popup by the userscript or bookmarklet.
  useEffect(() => {
    const onMessage = async (event) => {
      if (!isWalmartOrigin(event.origin)) return
      if (pickerRef.current && event.source !== pickerRef.current) return
      const data = event.data
      if (data?.type !== WALMART_PICK_MESSAGE || typeof data.itemId !== 'string') return
      const target = pickingRef.current
      if (!target) return

      setPicking(null)
      try {
        // A new product replaces the old one's pack size: take it from the product's title
        // ("…Ground Beef, 1 lb Tray") when there is one, otherwise clear it.
        const guess = guessPackageSize(data.title)
        let updated
        try {
          updated = await updateIngredient(target.ingredientId, { walmart_item_id: data.itemId, walmart_package_size: guess })
        } catch (err) {
          if (!guess) throw err
          updated = await updateIngredient(target.ingredientId, { walmart_item_id: data.itemId, walmart_package_size: '' })
        }
        void handleSaved(target.ingredientId, updated)
        const title = productTitle(data.title)
        const size = updated.walmart_package_size
        setNotice({
          ingredientId: target.ingredientId,
          text: `${title ? `Linked to ${title}` : 'Linked'}. ${size ? `Pack size ${size}, from the title; change it if that’s wrong.` : 'Add its pack size to get the right count.'}`,
        })
        pickerRef.current?.close()
        pickerRef.current = null
        window.focus()
      } catch (err) {
        setNotice({ ingredientId: target.ingredientId, text: cleanError(err), error: true })
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // Stop waiting if the Walmart window is closed without sending anything.
  useEffect(() => {
    if (!picking) return undefined
    const timer = setInterval(() => {
      if (!pickerRef.current || pickerRef.current.closed) {
        pickerRef.current = null
        setPicking(null)
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [picking])

  // Returns false when the browser blocked the popup, so a plain link can open instead.
  const startPicking = (item) => {
    const popup = openWalmartPicker(walmartSearchUrl(item.name))
    if (!popup) return false
    pickerRef.current = popup
    setEditingIndex(null)
    setNotice(null)
    setPicking({ ingredientId: item.ingredient_id, name: item.name })
    return true
  }

  const cancelPicking = () => {
    pickerRef.current?.close()
    pickerRef.current = null
    setPicking(null)
  }

  const toggleSkipped = (index) => {
    setSkipped((current) => {
      const next = new Set(current)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  // Unchecked rows are left out of both Copy and the Walmart cart.
  const needed = items.filter((_, index) => !skipped.has(index))
  const text = needed.map((item) => item.line).join('\n')
  const linked = needed.filter((item) => item.walmart_item_id)
  const cartEntries = linked.map((item) => ({ itemId: item.walmart_item_id, quantity: item.walmart_quantity ?? 1 }))
  const uncounted = linked.filter((item) => item.walmart_quantity == null).length

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      // ignore
    }
  }

  return (
    // No close-on-backdrop-click: linking a product means clicking away to Walmart, and a stray
    // click (or a text selection dragged past the edge) would close the list.
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[90vh] w-full max-w-lg flex-col gap-4 rounded border border-mise-700 bg-mise-950 p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h2 id={titleId} className="text-base font-semibold text-mise-300">Shopping List</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-mise-500 transition hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember">
            <X size={16} />
          </button>
        </div>

        {items.length === 0 ? (
          <p className="text-sm text-mise-500">No ingredients in these recipes.</p>
        ) : (
          <ul className="-mx-1 divide-y divide-mise-800 overflow-y-auto rounded border border-mise-800 bg-mise-900">
            {items.map((item, index) => {
              const linkable = item.ingredient_id != null
              const isPicking = linkable && picking?.ingredientId === item.ingredient_id
              const rowNotice = linkable && notice?.ingredientId === item.ingredient_id ? notice : null
              const isSkipped = skipped.has(index)
              return (
                <li key={`${item.line}-${index}`} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-3">
                    <label className={`flex min-w-0 cursor-pointer items-center gap-2.5 text-sm ${isSkipped ? 'text-mise-600 line-through' : 'text-mise-300'}`}>
                      <input
                        type="checkbox"
                        checked={!isSkipped}
                        onChange={() => toggleSkipped(index)}
                        className="h-4 w-4 shrink-0 cursor-pointer accent-ember"
                        aria-label={`Need ${item.name}`}
                      />
                      <span className="min-w-0">
                        {item.name}
                        {item.amount && <span className={isSkipped ? '' : 'text-mise-500'}> · {item.amount}</span>}
                      </span>
                    </label>
                    <div className="flex shrink-0 items-center gap-1">
                      {item.walmart_item_id ? (
                        <a
                          href={walmartProductUrl(item.walmart_item_id)}
                          target="_blank"
                          rel="noreferrer noopener"
                          className={`${smallButtonCls} text-emerald-600 dark:text-emerald-400`}
                          aria-label={`${item.name}: linked Walmart product (opens Walmart)`}
                        >
                          <Check size={12} aria-hidden="true" /> Linked
                        </a>
                      ) : (
                        <a
                          href={walmartSearchUrl(item.name)}
                          target="_blank"
                          rel="noreferrer noopener"
                          onClick={(e) => { if (linkable && startPicking(item)) e.preventDefault() }}
                          className={smallButtonCls}
                          aria-label={linkable ? `Search Walmart and pick a product for ${item.name}` : `Search Walmart for ${item.name}`}
                        >
                          <Search size={12} aria-hidden="true" /> Search
                        </a>
                      )}
                      {linkable && editingIndex !== index && (
                        <button
                          type="button"
                          onClick={() => { setNotice(null); setEditingSize(false); setEditingIndex(index) }}
                          className={smallButtonCls}
                          aria-label={`${item.walmart_item_id ? 'Change' : 'Link'} the Walmart product for ${item.name}`}
                        >
                          <Link2 size={12} aria-hidden="true" /> {item.walmart_item_id ? 'Change' : 'Link'}
                        </button>
                      )}
                    </div>
                  </div>
                  {item.walmart_item_id && !isSkipped && editingIndex !== index && (
                    <CartQuantity item={item} onSetSize={() => { setNotice(null); setEditingSize(true); setEditingIndex(index) }} />
                  )}
                  {isPicking && (
                    <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-mise-400" role="status">
                      In the Walmart window, open the product you want and click Send to Mise.
                      <button type="button" onClick={() => setShowSetup(true)} className="underline underline-offset-2 hover:text-mise-300">Not set up?</button>
                      <button type="button" onClick={cancelPicking} className="underline underline-offset-2 hover:text-mise-300">Cancel</button>
                    </p>
                  )}
                  {rowNotice && (
                    <p className={`mt-1.5 text-xs ${rowNotice.error ? 'text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`} role="status">
                      {rowNotice.text}
                    </p>
                  )}
                  {editingIndex === index && (
                    <LinkEditor
                      item={item}
                      focusSize={editingSize}
                      onSaved={(updated) => handleSaved(item.ingredient_id, updated)}
                      onCancel={() => setEditingIndex(null)}
                      onPick={() => startPicking(item)}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}

        <SetupHelp open={showSetup} onToggle={setShowSetup} />

        <p className="text-xs text-mise-500">
          Uncheck what you already have.{' '}
          {linked.length > 0
            ? 'Adds the packs shown to your Walmart cart for you to review. Nothing is bought.'
            : 'Link items to Walmart products to send them to your cart in one go.'}
          {uncounted > 0 && (
            <span className="text-amber-700 dark:text-amber-400">
              {' '}{uncounted === 1 ? '1 product goes in' : `${uncounted} products go in`} as 1 pack; check {uncounted === 1 ? 'its quantity' : 'those quantities'} at checkout.
            </span>
          )}
        </p>

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded border border-mise-800 px-3 py-2 text-sm text-mise-400 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember">
            Close
          </button>
          <button
            type="button"
            onClick={handleCopy}
            disabled={needed.length === 0}
            className="inline-flex items-center gap-2 rounded border border-mise-800 px-3 py-2 text-sm text-mise-400 transition hover:border-mise-700 hover:text-mise-300 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
          >
            <ClipboardCopy size={14} />
            {copied ? 'Copied!' : 'Copy'}
          </button>
          {linked.length > 0 ? (
            <a
              href={walmartCartUrl(cartEntries)}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-2 rounded bg-ember px-4 py-2 text-sm font-semibold text-mise-950 transition hover:bg-ember-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
            >
              <ShoppingCart size={14} />
              Walmart cart ({linked.length} of {needed.length})
              <ExternalLink size={12} aria-hidden="true" />
            </a>
          ) : (
            <button
              type="button"
              disabled
              className="inline-flex items-center gap-2 rounded bg-ember px-4 py-2 text-sm font-semibold text-mise-950 opacity-50"
            >
              <ShoppingCart size={14} />
              Walmart cart (0 of {needed.length})
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
