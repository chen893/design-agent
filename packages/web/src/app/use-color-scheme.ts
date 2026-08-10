import { useCallback, useEffect, useState } from 'react'

type ColorScheme = 'light' | 'dark'

export function resolveInitialColorScheme(
  savedScheme: string | null,
  prefersDark: boolean,
): ColorScheme {
  if (savedScheme === 'dark' || savedScheme === 'light') return savedScheme
  return prefersDark ? 'dark' : 'light'
}

function getInitialColorScheme(): ColorScheme {
  if (typeof window === 'undefined') return 'light'
  try {
    return resolveInitialColorScheme(
      localStorage.getItem('color-scheme'),
      window.matchMedia('(prefers-color-scheme: dark)').matches,
    )
  } catch {
    return 'light'
  }
}

export function useColorScheme() {
  const [scheme, setScheme] = useState<ColorScheme>(getInitialColorScheme)

  useEffect(() => {
    document.documentElement.setAttribute('data-color-scheme', scheme)
    document.body.setAttribute('data-new-layout', '')
    try { localStorage.setItem('color-scheme', scheme) } catch {}
  }, [scheme])

  const toggleTheme = useCallback(() => {
    setScheme(current => current === 'dark' ? 'light' : 'dark')
  }, [])

  return { scheme, toggleTheme }
}
