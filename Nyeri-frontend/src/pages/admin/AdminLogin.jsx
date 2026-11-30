import { useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { Landmark, AlertCircle, Eye, EyeOff } from 'lucide-react'
import { Button } from '../../components/ui'
import APIService from '../../services/api'

export default function AdminLogin() {
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  function handleLogin(e) {
    e.preventDefault()
    setError('')
    setLoading(true)

    if (!email || !password) {
      setError('Enter both your email and password to continue.')
      setLoading(false)
      return
    }

    APIService.login(email, password)
      .then(response => {
        if (response.access_token) {
          localStorage.setItem('authToken', response.access_token)
          localStorage.setItem('adminName', response.admin || email)
          localStorage.setItem('userName', response.name || '')
          navigate('/admin')
        } else {
          setError(response.error || response.message || 'Login failed: No token received')
          setLoading(false)
        }
      })
      .catch(err => {
        console.error('Login error:', err)
        setError('Invalid credentials or server error')
        setLoading(false)
      })
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-paper px-4">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-8">
          <span className="flex h-11 w-11 items-center justify-center rounded bg-forest-700 text-white mb-3">
            <Landmark size={20} />
          </span>
          <p className="font-serif font-semibold text-lg text-ink">Nyeri Accountability Platform</p>
          <p className="text-sm text-ink-muted">Admin sign in</p>
        </div>

        <div className="bg-white border border-line rounded-md shadow-card p-6">
          <form onSubmit={handleLogin} className="space-y-4">
            {error && (
              <div className="flex items-start gap-2 rounded bg-clay-50 border border-clay-100 p-3 text-sm text-clay-600">
                <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
              </div>
            )}
            <Field
              label="Email address"
              type="email"
              value={email}
              onChange={setEmail}
              placeholder="admin@nyeri-accountability.org"
            />
            <Field
              label="Password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={setPassword}
              placeholder="••••••••"
              rightSlot={
                <button
                  type="button"
                  onClick={() => setShowPassword(prev => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="text-ink-muted hover:text-ink p-1 rounded focus:outline-none focus:ring-1 focus:ring-forest-600"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              }
            />
            <Button type="submit" className="w-full justify-center" disabled={loading}>
              {loading ? 'Signing in...' : 'Sign in'}
            </Button>
            <Link
              to="/admin/reset-password"
              className="block text-sm text-forest-700 hover:underline w-full text-center"
            >
              Forgot password?
            </Link>
          </form>
        </div>

        <p className="text-center text-xs text-ink-faint mt-6">
          Public users don&apos;t need an account.{' '}
          <Link to="/" className="text-forest-700 hover:underline">
            Browse governance data &rarr;
          </Link>
        </p>
      </div>
    </div>
  )
}

function Field({ label, type, value, onChange, placeholder, rightSlot }) {
  return (
    <label className="block text-sm">
      <span className="text-ink-muted text-xs">{label}</span>
      <div className="relative mt-1 flex items-center">
        <input
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={`w-full rounded border border-line px-3 py-2.5 text-sm outline-none focus:border-forest-600 focus:ring-1 focus:ring-forest-600 ${
            rightSlot ? 'pr-10' : ''
          }`}
        />
        {rightSlot && (
          <div className="absolute right-2.5 flex items-center">
            {rightSlot}
          </div>
        )}
      </div>
    </label>
  )
}