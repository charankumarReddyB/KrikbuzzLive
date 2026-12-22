import { Redis } from 'ioredis'

export interface PubSubBus {
  publish(channel: string, message: string): Promise<void>
  subscribe(channel: string, handler: (message: string) => void): Promise<() => Promise<void>>
  close(): Promise<void>
  kind: 'memory' | 'redis'
  redisClient?: Redis
}

export function createInMemoryPubSub(): PubSubBus {
  const listeners = new Map<string, Set<(message: string) => void>>()

  return {
    kind: 'memory',

    async publish(channel: string, message: string): Promise<void> {
      const group = listeners.get(channel)
      if (!group) return
      for (const handler of Array.from(group)) {
        handler(message)
      }
    },

    async subscribe(channel: string, handler: (message: string) => void): Promise<() => Promise<void>> {
      let group = listeners.get(channel)
      if (!group) {
        group = new Set()
        listeners.set(channel, group)
      }
      group.add(handler)
      return async () => {
        group?.delete(handler)
        if (group && group.size === 0) {
          listeners.delete(channel)
        }
      }
    },

    async close(): Promise<void> {
      listeners.clear()
    },
  }
}

export async function createRedisPubSub(redisUrl: string): Promise<PubSubBus> {
  const pub = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 })
  const sub = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 })

  await Promise.all([pub.connect(), sub.connect()])

  const handlersByChannel = new Map<string, Set<(message: string) => void>>()

  sub.on('message', (channel: string, message: string) => {
    const group = handlersByChannel.get(channel)
    if (!group) return
    for (const handler of group) {
      handler(message)
    }
  })

  return {
    kind: 'redis',
    redisClient: pub,

    async publish(channel: string, message: string): Promise<void> {
      await pub.publish(channel, message)
    },

    async subscribe(channel: string, handler: (message: string) => void): Promise<() => Promise<void>> {
      let group = handlersByChannel.get(channel)
      const needsRedisSub = !group
      if (!group) {
        group = new Set()
        handlersByChannel.set(channel, group)
      }
      group.add(handler)
      if (needsRedisSub) {
        await sub.subscribe(channel)
      }
      return async () => {
        group?.delete(handler)
        if (group && group.size === 0) {
          handlersByChannel.delete(channel)
          await sub.unsubscribe(channel)
        }
      }
    },

    async close(): Promise<void> {
      handlersByChannel.clear()
      await Promise.allSettled([pub.quit(), sub.quit()])
    },
  }
}
