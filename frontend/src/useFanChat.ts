import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api, type ChatMessageItem } from './services'

export type ChatFeedbackState =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'blocked'; message: string }
  | { kind: 'rate-limited'; message: string }
  | { kind: 'error'; message: string }

export interface FanChatState {
  messages: ChatMessageItem[]
  loading: boolean
  loadError: string
  feedback: ChatFeedbackState
  send: (text: string) => Promise<boolean>
  clearFeedback: () => void
  refresh: () => void
}

const MAX_DISPLAYED_MESSAGES = 80

function appendUniqueMessage(list: ChatMessageItem[], msg: ChatMessageItem): ChatMessageItem[] {
  if (list.some((m) => m.id === msg.id)) return list
  const next = [...list, msg]
  return next.length > MAX_DISPLAYED_MESSAGES ? next.slice(-MAX_DISPLAYED_MESSAGES) : next
}

export function useFanChat(
  matchId: string,
  token: string | null,
  incomingChat: ChatMessageItem | null,
): FanChatState {
  const [messages, setMessages] = useState<ChatMessageItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [feedback, setFeedback] = useState<ChatFeedbackState>({ kind: 'idle' })

  const mountedRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)

  const loadHistory = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)

    try {
      const res = await api.chatHistory(matchId, controller.signal)
      if (!mountedRef.current || controller.signal.aborted) return
      setMessages(res.messages)
      setLoadError('')
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) return
      setLoadError(err instanceof Error ? err.message : 'Unable to load chat history.')
    } finally {
      if (mountedRef.current && !controller.signal.aborted) {
        setLoading(false)
      }
    }
  }, [matchId])

  useEffect(() => {
    mountedRef.current = true
    loadHistory()
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [loadHistory])

  useEffect(() => {
    setFeedback({ kind: 'idle' })
  }, [token, matchId])

  useEffect(() => {
    if (!incomingChat || incomingChat.matchId !== matchId) return
    setMessages((prev) => appendUniqueMessage(prev, incomingChat))
  }, [incomingChat, matchId])

  const send = useCallback(
    async (rawText: string): Promise<boolean> => {
      const text = rawText.trim()
      if (!text || feedback.kind === 'sending') return false
      if (!token) {
        setFeedback({ kind: 'error', message: 'Sign in to send messages in Fan Zone.' })
        return false
      }

      setFeedback({ kind: 'sending' })
      try {
        const res = await api.chat(matchId, text, token)
        if (!mountedRef.current) return true
        setMessages((prev) => appendUniqueMessage(prev, res.message))
        setFeedback({ kind: 'idle' })
        return true
      } catch (err) {
        if (!mountedRef.current) return false
        if (err instanceof ApiError) {
          if (err.status === 422) {
            setFeedback({ kind: 'blocked', message: err.message })
            return false
          }
          if (err.status === 429) {
            setFeedback({ kind: 'rate-limited', message: err.message })
            return false
          }
        }
        setFeedback({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Unable to send message.',
        })
        return false
      }
    },
    [feedback.kind, matchId, token],
  )

  return {
    messages,
    loading,
    loadError,
    feedback,
    send,
    clearFeedback: () => setFeedback({ kind: 'idle' }),
    refresh: loadHistory,
  }
}
