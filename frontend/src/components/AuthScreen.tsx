import React, { useState } from 'react'
import { Disc3, Eye, EyeOff, ShieldCheck } from 'lucide-react'
import { apiFetch } from '../api'
import { LanguageSwitcher, useI18n } from '../i18n/I18nContext'
import type { User } from '../types'

interface AuthScreenProps {
  needsSetup: boolean
  allowRegistration?: boolean
  onAuthenticated: (user: User) => void
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  needsSetup,
  allowRegistration = true,
  onAuthenticated,
}) => {
  const { lang, t } = useI18n()
  const canRegister = needsSetup || allowRegistration
  const [mode, setMode] = useState<'login' | 'register'>(needsSetup ? 'register' : 'login')
  const [identifier, setIdentifier] = useState('')
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      if (mode === 'login') {
        const res = await apiFetch<{ user: User }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ identifier, password }),
        })
        onAuthenticated(res.user)
      } else {
        const res = await apiFetch<{ user: User }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ username, email, password, lang }),
        })
        onAuthenticated(res.user)
      }
    } catch (err: any) {
      setError(err?.message || t('Login error', 'Erreur de connexion'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-dvh flex items-center justify-center px-4 py-12 bg-[#0e0f12]">
      <div className="w-full max-w-md rounded-2xl bg-[#15171c] border border-zinc-800 p-8 shadow-2xl">
        <div className="flex items-start justify-between gap-3 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <Disc3 className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-zinc-100">Mini Vinyl Studio</h1>
              <p className="text-xs text-zinc-400">
                {t('Custom Mini Vinyl Creator', 'Créateur de mini vinyles personnalisés')}
              </p>
            </div>
          </div>
          <LanguageSwitcher />
        </div>

        {needsSetup && mode === 'register' && (
          <div className="mb-5 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <span>
              {t(
                'First account created: you will automatically become the Studio administrator.',
                'Premier compte créé : vous deviendrez automatiquement administrateur du Studio.'
              )}
            </span>
          </div>
        )}

        <h2 className="text-base font-medium text-zinc-200 mb-4">
          {mode === 'login' ? t('Sign in', 'Connexion') : t('Create an account', 'Créer un compte')}
        </h2>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'login' ? (
            <div>
              <label htmlFor="login-identifier" className="block text-xs font-medium text-zinc-300 mb-1.5">
                {t('Username or email', "Nom d'utilisateur ou courriel")}
              </label>
              <input
                id="login-identifier"
                name="username"
                type="text"
                autoComplete="username"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0e0f12] border border-zinc-700 text-zinc-100 text-sm focus:outline-none focus:border-amber-400"
                placeholder={t('username or you@example.com', 'utilisateur ou vous@exemple.com')}
              />
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="reg-username" className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t('Username', "Nom d'utilisateur")}
                </label>
                <input
                  id="reg-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="next"
                  required
                  minLength={2}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#0e0f12] border border-zinc-700 text-zinc-100 text-sm focus:outline-none focus:border-amber-400"
                  placeholder={t('Your name or handle', 'Votre prénom ou pseudo')}
                />
              </div>
              <div>
                <label htmlFor="reg-email" className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t('Email address', 'Adresse courriel')}
                </label>
                <input
                  id="reg-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  enterKeyHint="next"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#0e0f12] border border-zinc-700 text-zinc-100 text-sm focus:outline-none focus:border-amber-400"
                  placeholder={t('you@example.com', 'vous@exemple.com')}
                />
              </div>
            </>
          )}

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="auth-password" className="block text-xs font-medium text-zinc-300">
                {t('Password', 'Mot de passe')}
              </label>
              <button
                type="button"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
                className="text-xs text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {showPassword ? t('Hide', 'Masquer') : t('Show', 'Afficher')}
              </button>
            </div>
            <input
              id="auth-password"
              name={mode === 'login' ? 'current-password' : 'new-password'}
              type={showPassword ? 'text' : 'password'}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              enterKeyHint="done"
              required
              minLength={mode === 'register' ? 6 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0e0f12] border border-zinc-700 text-zinc-100 text-sm focus:outline-none focus:border-amber-400"
              placeholder="••••••••"
            />
          </div>

          {error && (
            <div role="alert" className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-sm transition-colors cursor-pointer"
          >
            {loading
              ? t('Loading...', 'Chargement...')
              : mode === 'login'
                ? t('Sign in', 'Se connecter')
                : t('Create account', 'Créer mon compte')}
          </button>
        </form>

        {(canRegister || mode === 'register') && !needsSetup && (
          <div className="mt-6 pt-4 border-t border-zinc-800 text-center">
            <button
              type="button"
              onClick={() => {
                setError('')
                setMode(mode === 'login' ? 'register' : 'login')
              }}
              className="text-xs text-zinc-400 hover:text-amber-300 transition-colors cursor-pointer"
            >
              {mode === 'login'
                ? t("Don't have an account yet? Sign up", 'Pas encore de compte ? Créer un compte')
                : t('Already have an account? Sign in', 'Déjà un compte ? Se connecter')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
