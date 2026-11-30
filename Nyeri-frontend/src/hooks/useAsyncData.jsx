import { useState, useEffect, useCallback, useRef } from 'react'

/**
 * Global cache for sharing data across components and persisting across mounts
 * Module-level Map that survives component unmount/remount cycles
 */
export const globalCache = new Map()

export function useAsyncData(key, fetcher, options = {}) {
  const {
    immediate = true,
    cacheTime = 5 * 60 * 1000,
    retry = 1,
    retryDelay = 1000,
    onSuccess,
    onError,
    persistent = true,
  } = options

  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [isLoading, setIsLoading] = useState(immediate)
  const [isRefreshing, setIsRefreshing] = useState(false)

  const cacheRef = useRef(new Map())
  const abortRef = useRef(null)
  const mountedRef = useRef(true)
  const fetcherRef = useRef(fetcher)
  const onSuccessRef = useRef(onSuccess)
  const onErrorRef = useRef(onError)

  fetcherRef.current = fetcher
  onSuccessRef.current = onSuccess
  onErrorRef.current = onError

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (abortRef.current) abortRef.current.abort()
    }
  }, [])

  const getCache = useCallback(
    () => (persistent ? globalCache : cacheRef.current),
    [persistent]
  )

  const execute = useCallback(
    async (isRetry = false) => {
      if (!isRetry) {
        const cache = getCache()
        const cached = cache.get(key)
        if (cached && Date.now() - cached.timestamp < cacheTime) {
          if (mountedRef.current) {
            setData(cached.data)
            setError(null)
            setIsLoading(false)
          }
          return cached.data
        }
      }

      if (mountedRef.current) {
        if (!isRetry) setIsLoading(true)
        else setIsRefreshing(true)
        setError(null)
      }

      if (abortRef.current) abortRef.current.abort()
      const controller = new AbortController()
      abortRef.current = controller

      let attempt = 0
      while (attempt <= retry) {
        try {
          const result = await fetcherRef.current(controller.signal)

          if (!mountedRef.current || controller.signal.aborted) return null

          const cache = getCache()
          cache.set(key, { data: result, timestamp: Date.now() })

          setData(result)
          setError(null)
          if (!isRetry) setIsLoading(false)
          else setIsRefreshing(false)
          onSuccessRef.current?.(result)
          return result
        } catch (err) {
          if (err?.name === 'AbortError' || !mountedRef.current || controller.signal.aborted) {
            return null
          }

          attempt++
          if (attempt <= retry) {
            await new Promise((r) => setTimeout(r, retryDelay * attempt))
          } else {
            setError(err)
            if (!isRetry) setIsLoading(false)
            else setIsRefreshing(false)
            onErrorRef.current?.(err)
            throw err
          }
        }
      }
    },
    [key, cacheTime, retry, retryDelay, getCache]
  )

  useEffect(() => {
    if (immediate) {
      execute(false).catch(() => {})
    }
  }, [immediate, execute])

  const refresh = useCallback(() => execute(true).catch(() => null), [execute])
  const clearCache = useCallback(() => getCache().delete(key), [key, getCache])

  return {
    data,
    error,
    isLoading,
    isRefreshing,
    refresh,
    clearCache,
    execute,
  }
}

export function useSharedAsyncData(key, fetcher, options = {}) {
  return useAsyncData(key, fetcher, { ...options, persistent: true })
}

export function Skeleton({ className = '', variant = 'text' }) {
  const base = 'animate-pulse bg-forest-100 rounded'
  const variants = {
    text: 'h-4 w-3/4 inline-block',
    title: 'h-6 w-1/2 inline-block',
    card: 'h-32 w-full',
    avatar: 'h-12 w-12 rounded-full',
    badge: 'h-6 w-20 rounded inline-block',
    kpi: 'h-10 w-24 inline-block',
    chart: 'h-64 w-full',
    tableRow: 'h-10 w-full',
  }
  const inlineVariants = ['text', 'title', 'badge', 'kpi']
  const Tag = inlineVariants.includes(variant) ? 'span' : 'div'
  return <Tag className={`${base} ${variants[variant]} ${className}`} />
}

export function AsyncContent({
  children,
  isLoading,
  error,
  skeleton,
  emptyMessage = 'No data available',
  onRetry,
}) {
  if (isLoading) {
    return (
      skeleton || (
        <div className="space-y-4">
          <Skeleton variant="title" className="w-1/3" />
          <Skeleton variant="text" className="w-1/2" />
          <Skeleton variant="text" className="w-1/3" />
        </div>
      )
    )
  }

  if (error) {
    return (
      <div className="text-center py-8 text-ink-danger">
        <p className="mb-2">Failed to load</p>
        <p className="text-sm text-ink-muted mb-4">{error.message}</p>
        <button type="button" onClick={onRetry} className="text-forest-700 hover:underline text-sm">
          Try again
        </button>
      </div>
    )
  }

  if (!children || (Array.isArray(children) && children.length === 0)) {
    return <div className="text-center py-8 text-ink-muted">{emptyMessage}</div>
  }

  return <>{children}</>
}