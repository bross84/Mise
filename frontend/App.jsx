import { Link, Route, Routes, useLocation } from 'react-router-dom'
import AddRecipe from './src/pages/AddRecipe.jsx'
import IngredientDatabase from './src/pages/IngredientDatabase.jsx'
import MealPlan from './src/pages/MealPlan.jsx'
import PdfLibrary from './src/pages/PdfLibrary.jsx'
import RecipeBrowser from './src/pages/RecipeBrowser.jsx'
import RecipeDetail from './src/pages/RecipeDetail.jsx'
import Settings from './src/pages/Settings.jsx'
import { useThemeContext } from './src/context/ThemeContext.jsx'
import { MealPlanProvider } from './src/context/MealPlanContext.jsx'
import UnitConverterModal from './src/components/UnitConverterModal.jsx'
import UpdateToast from './src/components/UpdateToast.jsx'
import { Sun, Moon, Monitor, Scale } from 'lucide-react'
import { useState } from 'react'

const GIT_SHA = import.meta.env.VITE_GIT_SHA || ''

const navItems = [
  { label: 'Recipes', to: '/' },
  { label: 'Meal Plan', to: '/meal-plan' },
  { label: 'Add Recipe', to: '/add' },
  { label: 'Ingredients', to: '/ingredients' },
  { label: 'PDF Library', to: '/pdfs' },
  { label: 'Settings', to: '/settings' },
]

const THEME_OPTIONS = [
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
]

function ThemeToggle({ compact = false }) {
  const { theme, setTheme } = useThemeContext()

  if (compact) {
    const order = THEME_OPTIONS.map((o) => o.value)
    const current = THEME_OPTIONS.find((o) => o.value === theme) ?? THEME_OPTIONS[0]
    const next = THEME_OPTIONS[(order.indexOf(theme) + 1) % order.length]
    const Icon = current.icon
    return (
      <button
        type="button"
        onClick={() => setTheme(next.value)}
        aria-label={`Theme: ${current.label}. Switch to ${next.label}.`}
        title={`Theme: ${current.label}`}
        className="rounded border border-mise-800 p-1.5 text-mise-500 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
      >
        <Icon size={15} />
      </button>
    )
  }

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="flex w-full items-center rounded border border-mise-800 text-xs font-medium"
    >
      {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          title={label}
          onClick={() => setTheme(value)}
          className={[
            'flex flex-1 items-center justify-center px-2 py-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember first:rounded-l last:rounded-r',
            theme === value ? 'bg-mise-800 text-mise-300' : 'text-mise-500 hover:text-mise-300',
          ].join(' ')}
        >
          <Icon size={15} />
          <span className="sr-only">{label}</span>
        </button>
      ))}
    </div>
  )
}

function App() {
  const location = useLocation()
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [isConverterOpen, setIsConverterOpen] = useState(false)

  const isNavItemActive = (to) => {
    if (to === '/') {
      return location.pathname === '/' || location.pathname.startsWith('/recipe/')
    }
    return location.pathname === to || location.pathname.startsWith(`${to}/`)
  }

  const linkClassName = (to) =>
    [
      'block py-2 pr-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember',
      isNavItemActive(to)
        ? 'rounded border-l-2 border-ember pl-3 text-mise-300'
        : 'pl-[14px] text-mise-500 hover:text-mise-300',
    ].join(' ')

  return (
    <MealPlanProvider>
    <div className="min-h-screen bg-mise-950 text-mise-300">
      <header className="fixed left-0 right-0 top-0 z-40 border-b border-mise-800 bg-mise-950/95 px-4 py-3 backdrop-blur lg:hidden">
        <div className="flex items-center justify-between">
          <Link to="/" onClick={() => setIsMenuOpen(false)} className="group">
            <p className="font-display text-2xl font-bold text-mise-300 transition group-hover:text-mise-200">Mise en Place</p>
            <p className="font-display text-xs italic text-mise-500 transition group-hover:text-mise-400">me-zohn plahs</p>
          </Link>
          <div className="flex items-center gap-2">
            <ThemeToggle compact />
            <button
              type="button"
              onClick={() => setIsConverterOpen(true)}
              aria-label="Open unit converter"
              className="rounded border border-mise-800 p-1.5 text-mise-500 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
            >
              <Scale size={15} />
            </button>
            <button
              type="button"
              onClick={() => setIsMenuOpen((current) => !current)}
              className="rounded border border-mise-800 px-3 py-1.5 text-sm font-medium text-mise-300 transition hover:border-mise-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
              aria-label="Toggle main menu"
              aria-expanded={isMenuOpen}
              aria-controls="main-navigation"
            >
              Menu
            </button>
          </div>
        </div>
      </header>

      {isMenuOpen && (
        <button
          type="button"
          aria-label="Close navigation menu"
          className="fixed inset-0 z-30 bg-mise-950/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember lg:hidden"
          onClick={() => setIsMenuOpen(false)}
        />
      )}

      <aside
        className={[
          'fixed left-0 top-0 z-40 flex h-screen w-64 flex-col border-r border-mise-800 bg-mise-950/95 px-4 py-6 backdrop-blur transition-transform',
          isMenuOpen ? 'translate-x-0' : '-translate-x-full',
          'lg:translate-x-0',
        ].join(' ')}
      >
        <div className="px-3">
          <Link to="/" onClick={() => setIsMenuOpen(false)} className="group">
            <p className="font-display text-3xl font-bold text-mise-300 transition group-hover:text-mise-200">Mise en Place</p>
            <p className="font-display text-xs italic text-mise-500 transition group-hover:text-mise-400">me-zohn plahs</p>
          </Link>
        </div>

        <nav id="main-navigation" aria-label="Main navigation" className="mt-8 space-y-1">
          {navItems.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className={linkClassName(item.to)}
              onClick={() => setIsMenuOpen(false)}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="mt-auto px-3 pt-4 border-t border-mise-800 space-y-2">
          <button
            type="button"
            onClick={() => { setIsConverterOpen(true); setIsMenuOpen(false) }}
            className="flex w-full items-center gap-2.5 rounded border border-mise-800 px-3 py-2 text-sm text-mise-500 transition hover:border-mise-700 hover:text-mise-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
          >
            <Scale size={15} />
            <span>Unit Converter</span>
          </button>
          <div className="pt-1 border-t border-mise-800/60">
            <p className="px-1 pb-1 text-[10px] font-medium uppercase tracking-wider text-mise-600">Nutrition Lookup</p>
            <div className="space-y-0.5">
              {[
                { label: 'MyNetDiary', href: 'https://www.mynetdiary.com/foodSearch.do' },
                { label: 'FatSecret', href: 'https://foods.fatsecret.com/calories-nutrition' },
                { label: 'Open Food Facts', href: 'https://us.openfoodfacts.org/' },
              ].map(({ label, href }) => (
                <a
                  key={href}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-mise-600 transition hover:text-mise-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember"
                >
                  <span className="text-mise-700">↗</span>
                  {label}
                </a>
              ))}
            </div>
          </div>
          <ThemeToggle />
          {GIT_SHA && (
            <a
              href={`https://github.com/bross84/Mise/commit/${GIT_SHA}`}
              target="_blank"
              rel="noopener noreferrer"
              className="block px-1 text-center text-[10px] text-mise-700 transition hover:text-mise-500"
            >
              {GIT_SHA.slice(0, 7)}
            </a>
          )}
        </div>
      </aside>

      {isConverterOpen && <UnitConverterModal onClose={() => setIsConverterOpen(false)} />}
      <UpdateToast />

      <main className="min-h-screen px-4 pb-6 pt-20 lg:ml-64 lg:p-8">
        <Routes>
          <Route path="/" element={<RecipeBrowser />} />
          <Route path="/recipe/:id" element={<RecipeDetail key={location.pathname} />} />
          <Route path="/add" element={<AddRecipe key={location.key} />} />
          <Route path="/meal-plan" element={<MealPlan />} />
          <Route path="/ingredients" element={<IngredientDatabase />} />
          <Route path="/pdfs" element={<PdfLibrary />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>
    </div>
    </MealPlanProvider>
  )
}

export default App
