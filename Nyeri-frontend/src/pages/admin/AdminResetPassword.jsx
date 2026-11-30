import { useState } from 'react'
import { useSearchParams, useNavigate, Link } from 'react-router-dom'
import { Landmark, AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react'
import { Button } from '../../components/ui'
import APIService from '../../services/api'

export default function AdminResetPassword() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const token = searchParams.get('token') || ''

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)

  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [linkSent, setLinkSent] = useState(false)
  const [loading, setLoading] = useState(false)

  async function handleRequestLink(e) {
    e.preventDefault()
    setError('')
    const trimmed = email.trim()
    if (!trimmed) {
      setError('Enter your admin email address.')
      return
    }
    setLoading(true)
    try {
      await APIService.forgotPassword(trimmed)
      setLinkSent(true)
    } catch (err) {
      setError(err.message || 'Could not send reset link.')
    } finally {
      setLoading(false)
    }
  }

  async function handleResetSubmit(e) {
    e.preventDefault()
    setError('')

    if (password.length < 8) {
      setError('New password must be at least 8 characters long.')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }

    setLoading(true)
    try {
      await APIService.resetPassword(token, password)
      setSuccess(true)
      setTimeout(() => navigate('/admin/login'), 2500)
    } catch (err) {
      setError(err.message || 'Reset link is invalid or has expired.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-paper px-4">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-8">
          <span className="flex h-11 w-11 items-center justify-center rounded bg-forest-700 text-white mb-3">
            <Landmark size={20} />
          </span>
          <p className="font-serif font-semibold text-lg text-ink">Nyeri Accountability Platform</p>
          <p className="text-sm text-ink-muted">
            {token ? 'Create a new admin password' : 'Forgot admin password'}
          </p>
        </div>

        <div className="bg-white border border-line rounded-md shadow-card p-6">
          {success ? (
            <div className="text-center py-4">
              <CheckCircle2 size={28} className="mx-auto text-forest-600 mb-3" />
              <p className="font-medium text-ink mb-1">Password updated</p>
              <p className="text-sm text-ink-muted mb-4">
                Your admin password has been reset. Redirecting to sign in...
              </p>
              <Link to="/admin/login" className="text-sm text-forest-700 hover:underline">
                Go to sign in now &rarr;
              </Link>
            </div>
          ) : token ? (
            <form onSubmit={handleResetSubmit} className="space-y-4">
              {error && (
                <div className="flex items-start gap-2 rounded bg-clay-50 border border-clay-100 p-3 text-sm text-clay-600">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
                </div>
              )}
              <PasswordField
                label="New password"
                value={password}
                onChange={setPassword}
                show={showPassword}
                onToggle={() => setShowPassword(prev => !prev)}
                placeholder="At least 8 characters"
              />
              <PasswordField
                label="Confirm new password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                show={showConfirm}
                onToggle={() => setShowConfirm(prev => !prev)}
                placeholder="Re-enter new password"
              />
              <Button type="submit" className="w-full justify-center" disabled={loading}>
                {loading ? 'Updating password...' : 'Reset password'}
              </Button>
              <Link
                to="/admin/login"
                className="block text-sm text-ink-muted hover:text-ink text-center"
              >
                Back to sign in
              </Link>
            </form>
          ) : linkSent ? (
            <div className="text-center py-4">
              <CheckCircle2 size={28} className="mx-auto text-forest-600 mb-3" />
              <p className="font-medium text-ink mb-1">Check your email</p>
              <p className="text-sm text-ink-muted mb-4">
                If <span className="font-medium text-ink">{email}</span> has an admin account, a reset link has been sent.
              </p>
              <Link to="/admin/login" className="text-sm text-forest-700 hover:underline">
                Back to sign in
              </Link>
            </div>
          ) : (
            <form onSubmit={handleRequestLink} className="space-y-4">
              {error && (
                <div className="flex items-start gap-2 rounded bg-clay-50 border border-clay-100 p-3 text-sm text-clay-600">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
                </div>
              )}
              <p className="text-sm text-ink-muted">
                Enter your admin email address and we&apos;ll send a password reset link to your inbox.
              </p>
              <label className="block text-sm">
                <span className="text-ink-muted text-xs">Email address</span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@nyeri-accountability.org"
                  className="mt-1 w-full rounded border border-line px-3 py-2.5 text-sm outline-none focus:border-forest-600 focus:ring-1 focus:ring-forest-600"
                />
              </label>
              <Button type="submit" className="w-full justify-center" disabled={loading}>
                {loading ? 'Sending reset link...' : 'Send reset link'}
              </Button>
              <Link
                to="/admin/login"
                className="block text-sm text-ink-muted hover:text-ink text-center"
              >
                Back to sign in
              </Link>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}

function PasswordField({ label, value, onChange, show, onToggle, placeholder }) {
  return (
    <label className="block text-sm">
      <span className="text-ink-muted text-xs">{label}</span>
      <div className="relative mt-1 flex items-center">
        <input
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded border border-line px-3 py-2.5 pr-10 text-sm outline-none focus:border-forest-600 focus:ring-1 focus:ring-forest-600"
        />
        <button
          type="button"
          onClick={onToggle}
          aria-label={show ? 'Hide password' : 'Show password'}
          className="absolute right-2.5 p-1 text-ink-muted hover:text-ink rounded focus:outline-none focus:ring-1 focus:ring-forest-600"
        >
          {show ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
    </label>
  )
}