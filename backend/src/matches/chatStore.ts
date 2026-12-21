import crypto from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { SupabaseConfig } from '../supabase.js'
import { AppError, type ChatMessage, type ChatMessageInput, type ChatStore } from '../types.js'

interface ChatRow {
  id: string
  match_id: string
  user_id: string
  author_name: string
  text: string
  created_at: string
}

function mapChatRow(row: ChatRow): ChatMessage {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    authorName: row.author_name,
    text: row.text,
    createdAt: row.created_at,
  }
}

export function createSupabaseChatStore(config: SupabaseConfig): ChatStore {
  const adminClient: SupabaseClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })

  return {
    async insertMessage(input: ChatMessageInput): Promise<ChatMessage> {
      const { data, error } = await adminClient
        .from('chat_messages')
        .insert({
          match_id: input.matchId,
          user_id: input.userId,
          author_name: input.authorName,
          text: input.text,
        })
        .select('*')
        .single<ChatRow>()

      if (error || !data) {
        console.error('Failed to insert chat message:', error?.message ?? 'No row returned')
        throw new AppError(500, 'Failed to save chat message.')
      }

      return mapChatRow(data)
    },

    async listRecentMessages(matchId: string, limit = 50): Promise<ChatMessage[]> {
      const { data, error } = await adminClient
        .from('chat_messages')
        .select('*')
        .eq('match_id', matchId)
        .order('created_at', { ascending: false })
        .limit(limit)

      if (error) {
        console.error('Failed to load chat messages:', error.message)
        throw new AppError(500, 'Failed to load chat messages.')
      }

      return (data as ChatRow[]).map(mapChatRow).reverse()
    },
  }
}

export function createInMemoryChatStore(): ChatStore {
  const rows: ChatMessage[] = []

  return {
    async insertMessage(input: ChatMessageInput): Promise<ChatMessage> {
      const created: ChatMessage = {
        id: crypto.randomUUID(),
        matchId: input.matchId,
        userId: input.userId,
        authorName: input.authorName,
        text: input.text,
        createdAt: new Date().toISOString(),
      }
      rows.push(created)
      return created
    },

    async listRecentMessages(matchId: string, limit = 50): Promise<ChatMessage[]> {
      return rows.filter((r) => r.matchId === matchId).slice(-limit)
    },
  }
}
