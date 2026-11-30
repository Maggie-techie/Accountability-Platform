import { useState, useRef, useEffect } from 'react'
import { NavLink, Outlet, Link } from 'react-router-dom'
import { Menu, X, Landmark, Shield, ChevronDown, Users, FileText, Cpu } from 'lucide-react'

// Navigation structure with dropdown groups
const navGroups = [
  {
    label: 'Leaders',
    icon: Users,
    items: [
      { to: '/leaders', label: 'All Leaders' },
      { to: '/county', label: 'County Government' },
      { to: '/constituencies', label: 'Constituencies' },
    ],
  },
  {
    label: 'Analysis',
    icon: FileText,
    items: [
      { to: '/accountability', label: 'Accountability Dashboard' },
      { to: '/rankings', label: 'Constituency Rankings' },
      { to: '/anomalies', label: 'Anomalies' },
      { to: '/reports', label: 'Reports' },
    ],
  },
  {
    label: 'Tools',
    icon: Cpu,
    items: [
      { to: '/assistant', label: 'AI Assistant' },
      { to: '/reviews', label: 'Public Reviews' },
      { to: '/about', label: 'About' },
    ],
  },
]

function Dropdown({ group, isMobile = false, onNavigate }) {
  const [open, setOpen] = useState(false)
  const dropdownRef = useRef(null)
  const closeTimeoutRef = useRef(null)

  // Close dropdown when clicking outside (desktop only)
  useEffect(() => {
    if (!isMobile) {
      const handleClickOutside = (e) => {
        if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
          setOpen(false)
        }
      }
      document.addEventListener('mousedown', handleClickOutside)
      return () => document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [isMobile])

  useEffect(() => {
    return () => {
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current)
        closeTimeoutRef.current = null
      }
    }
  }, [])

  const handleMouseEnter = () => {
    if (!isMobile) {
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current)
        closeTimeoutRef.current = null
      }
      setOpen(true)
    }
  }

  const handleMouseLeave = () => {
    if (!isMobile) {
      closeTimeoutRef.current = setTimeout(() => {
        setOpen(false)
        closeTimeoutRef.current = null
      }, 150)
    }
  }

  const handleItemClick = () => {
    setOpen(false)
    if (onNavigate) onNavigate()
  }

  if (group.isSingle) {
    return (
      <NavLink
        to={group.to}
        end={group.to === '/'}
        onClick={handleItemClick}
        className={({ isActive }) =>
          `px-3 py-2 rounded text-sm font-medium transition-colors ${
            isActive ? 'text-forest-700 bg-forest-50/30' : 'text-white/60 hover:text-white'
          }`
        }
      >
        {group.label}
      </NavLink>
    )
  }

  const Icon = group.icon

  return (
    <div
      ref={dropdownRef}
      className="relative"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-1.5 px-3 py-2 rounded text-sm font-medium transition-colors ${
          isMobile ? 'w-full text-left text-white/60 hover:text-white' : 'text-white/60 hover:text-white'
        }`}
        aria-haspopup="true"
        aria-expanded={open}
      >
        <Icon size={14} className="text-white/60" />
        {group.label}
        <ChevronDown size={12} className={`text-white/60 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          className={
            isMobile
              ? 'static w-full bg-ink/50 border-t border-line/50 py-1'
              : 'absolute top-full left-0 min-w-[200px] rounded-lg bg-ink border border-line/50 shadow-lg py-1 z-40'
          }
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
        >
          {group.items.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={handleItemClick}
              className={({ isActive }) =>
                `block px-4 py-2.5 text-sm transition-colors ${
                  isActive ? 'text-forest-700 bg-forest-50/30' : 'text-white/60 hover:text-white hover:bg-white/5'
                }${isMobile ? ' rounded-none' : ''}`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </div>
      )}
    </div>
  )
}

export default function PublicLayout() {
  const [mobileOpen, setMobileOpen] = useState(false)

  return (
    <div className="min-h-screen flex flex-col max-w-full overflow-x-clip">
      <header className="fixed top-0 inset-x-0 z-30 bg-forest-800 border-b border-forest-600 max-w-full">
        <div className="max-w-content mx-auto px-4 sm:px-6 flex items-center justify-between h-16 min-w-0">
          {/* Admin link on extreme left */}
          <div className="hidden lg:flex items-center mr-8 shrink-0">
            <Link to="/admin/login" className="text-sm text-forest-100 hover:text-white flex items-center gap-1.5 font-medium">
              <Shield size={14} /> Admin
            </Link>
          </div>

          <Link to="/" className="flex items-center gap-2 shrink-0">
            <span className="flex h-8 w-8 items-center justify-center rounded bg-forest-600 text-white">
              <Landmark size={16} />
            </span>
            <span className="font-serif font-semibold text-white leading-tight text-[15px]">
              Nyeri Accountability<span className="block text-[11px] font-sans font-normal text-forest-200 -mt-0.5">Governance Platform</span>
            </span>
          </Link>

          {/* Desktop Navigation */}
          <nav className="hidden lg:flex items-center gap-1 shrink-0">
            {navGroups.map((group) => (
              <Dropdown key={group.label} group={group} isMobile={false} />
            ))}
          </nav>

          {/* Mobile Menu Button */}
          <button
            type="button"
            className="lg:hidden p-2 text-forest-200 shrink-0"
            onClick={() => setMobileOpen(!mobileOpen)}
            aria-label="Toggle menu"
          >
            {mobileOpen ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>

        {/* Mobile Navigation */}
        {mobileOpen && (
          <nav className="lg:hidden border-t border-forest-700 bg-forest-900 px-4 py-3 flex flex-col gap-1">
            {navGroups.map((group) => (
              <Dropdown
                key={group.label}
                group={group}
                isMobile={true}
                onNavigate={() => setMobileOpen(false)}
              />
            ))}
            <Link
              to="/admin/login"
              onClick={() => setMobileOpen(false)}
              className="px-3 py-2.5 text-sm text-forest-200 flex items-center gap-1.5"
            >
              <Shield size={14} /> Admin
            </Link>
          </nav>
        )}
      </header>

      <main className="flex-1 pt-16 max-w-full overflow-x-clip">
        <Outlet />
      </main>

      <Footer />
    </div>
  )
}

function Footer() {
  return (
    <footer className="border-t border-forest-600/50 bg-forest-900 mt-20 max-w-full">
      <div className="max-w-content mx-auto px-4 sm:px-6 py-12 grid grid-cols-2 md:grid-cols-4 gap-8 min-w-0">
        <div className="col-span-2 min-w-0">
          <p className="font-serif font-semibold text-white mb-2">Nyeri Accountability Platform</p>
          <p className="text-sm text-white/60 max-w-sm">
            An independent civic-technology project making Nyeri County&apos;s public financial records
            easier to find, understand and investigate. Not affiliated with the county government.
          </p>
        </div>
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/30 mb-3">Platform</p>
          <ul className="space-y-2 text-sm text-white/60">
            <li><Link to="/accountability" className="hover:text-white">Accountability Dashboard</Link></li>
            <li><Link to="/rankings" className="hover:text-white">Constituency Rankings</Link></li>
            <li><Link to="/anomalies" className="hover:text-white">Anomalies</Link></li>
            <li><Link to="/reports" className="hover:text-white">Reports</Link></li>
            <li><Link to="/assistant" className="hover:text-white">AI Assistant</Link></li>
            <li><Link to="/reviews" className="hover:text-white">Public Reviews</Link></li>
          </ul>
        </div>
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/30 mb-3">Sources</p>
          <ul className="space-y-2 text-sm text-white/60">
            <li>Office of the Auditor-General</li>
            <li>National Treasury / NG-CDF Board</li>
            <li>Nyeri County Fiscal Reports</li>
          </ul>
        </div>
      </div>
      <div className="border-t border-line/50 py-4 text-center text-xs text-white/30">
        Built as a final-year civic-technology project. Data indicators require independent verification.
      </div>
    </footer>
  )
}