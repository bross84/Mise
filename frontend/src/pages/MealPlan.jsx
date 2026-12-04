import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ClipboardList, ShoppingCart, Trash2, X } from 'lucide-react'
import { useMealPlan } from '../context/MealPlanContext.jsx'
import { generateShoppingList } from '../api/client.js'
import RecipeImage from '../components/RecipeImage.jsx'
import ShoppingListModal from '../components/ShoppingListModal.jsx'
import { resolveUploadUrl } from '../utils/uploads.js'

function RecipeThumbnail({ imageUrl }) {
  return (
    <RecipeImage
      src={resolveUploadUrl(imageUrl)}
      className="h-full w-full object-cover"
      fallback={
        <div className="flex h-full w-full items-center justify-center text-xl text-mise-600">
          🍽️
        </div>
      }
    />
  )
}

export default function MealPlan() {
  const { items, remove, clear, loading, loadError } = useMealPlan()
  const [removing, setRemoving] = useState(null)
  const [clearing, setClearing] = useState(false)
  // { items, recipeIds } while the shopping list is open.
  const [shoppingList, setShoppingList] = useState(null)
  const [generatingList, setGeneratingList] = useState(false)
  const [generatingForId, setGeneratingForId] = useState(null)

  const handleRemove = async (itemId) => {
    setRemoving(itemId)
    try {
      await remove(itemId)
    } catch (err) {
      console.error('Failed to remove from meal plan:', err)
      window.alert('Failed to remove from meal plan.')
    } finally {
      setRemoving(null)
    }
  }

  const handleClear = async () => {
    if (!window.confirm('Clear the entire meal plan?')) return
    setClearing(true)
    try {
      await clear()
    } catch (err) {
      console.error('Failed to clear meal plan:', err)
      window.alert('Failed to clear meal plan.')
    } finally {
      setClearing(false)
    }
  }

  const handleGenerateSingle = async (recipeId, itemId) => {
    setGeneratingForId(itemId)
    try {
      const listItems = await generateShoppingList([recipeId])
      setShoppingList({ items: listItems, recipeIds: [recipeId] })
    } catch (err) {
      console.error('Failed to generate shopping list:', err)
      window.alert('Failed to generate shopping list.')
    } finally {
      setGeneratingForId(null)
    }
  }

  const handleGenerateShoppingList = async () => {
    if (items.length === 0) return
    setGeneratingList(true)
    try {
      const recipeIds = items.map((i) => i.recipe_id)
      const listItems = await generateShoppingList(recipeIds)
      setShoppingList({ items: listItems, recipeIds })
    } catch (err) {
      console.error('Failed to generate shopping list:', err)
      window.alert('Failed to generate shopping list.')
    } finally {
      setGeneratingList(false)
    }
  }

  return (
    <section className="mx-auto w-full max-w-3xl">
      {shoppingList !== null && (
        <ShoppingListModal items={shoppingList.items} recipeIds={shoppingList.recipeIds} onClose={() => setShoppingList(null)} />
      )}

      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold text-mise-300">Meal Plan</h1>
          <p className="mt-2 text-sm text-mise-500">
            Recipes you plan to make this week.
          </p>
        </div>

        {items.length > 0 && (
          <div className="flex shrink-0 items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleGenerateShoppingList}
              disabled={generatingList}
              className="inline-flex items-center gap-2 rounded border border-mise-700 bg-mise-800/60 px-3 py-2 text-sm font-medium text-mise-300 transition hover:border-mise-600 hover:bg-mise-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
            >
              <ShoppingCart size={14} />
              {generatingList ? 'Generating…' : 'Shopping List'}
            </button>
            <button
              type="button"
              onClick={handleClear}
              disabled={clearing}
              className="inline-flex items-center gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm font-medium text-rose-300 transition hover:border-rose-400 hover:bg-rose-500/20 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
            >
              <X size={14} />
              {clearing ? 'Clearing…' : 'Clear All'}
            </button>
          </div>
        )}
      </header>

      {loading ? (
        <div className="mt-8 border border-dashed border-mise-800 bg-mise-900/50 p-8 text-center text-mise-500">
          Loading…
        </div>
      ) : loadError ? (
        <div className="mt-8 rounded border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-200">
          Couldn’t load your meal plan. Reload the page to try again.
        </div>
      ) : items.length === 0 ? (
        <div className="mt-8 flex flex-col items-center gap-3 border border-dashed border-mise-800 bg-mise-900/50 p-10 text-center">
          <ClipboardList size={32} className="text-mise-700" />
          <p className="font-medium text-mise-400">Your meal plan is empty</p>
          <p className="text-sm text-mise-600">
            Add recipes from the{' '}
            <Link to="/" className="text-ember hover:underline">Recipe Browser</Link>
            {' '}or from any recipe page.
          </p>
        </div>
      ) : (
        <ul className="mt-6 flex flex-col gap-2">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-3 rounded border border-mise-800 bg-mise-900 px-3 py-2.5 transition hover:border-mise-700"
            >
              <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded border border-mise-800 bg-mise-800">
                <RecipeThumbnail imageUrl={item.image_url} />
              </div>

              <Link
                to={`/recipe/${item.recipe_id}`}
                className="min-w-0 flex-1 truncate font-medium text-mise-300 transition hover:text-mise-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
              >
                {item.title}
              </Link>

              <button
                type="button"
                onClick={() => handleGenerateSingle(item.recipe_id, item.id)}
                disabled={generatingForId === item.id}
                aria-label={`Shopping list for ${item.title}`}
                className="shrink-0 rounded p-1.5 text-mise-600 transition hover:text-mise-300 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
              >
                <ShoppingCart size={14} />
              </button>
              <button
                type="button"
                onClick={() => handleRemove(item.id)}
                disabled={removing === item.id}
                aria-label={`Remove ${item.title} from meal plan`}
                className="shrink-0 rounded p-1.5 text-mise-600 transition hover:text-rose-400 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
