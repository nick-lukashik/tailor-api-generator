import { afterEach, describe, expect, it, vi } from 'vitest'
import { Slots, TailorTexClient } from './tailor-api-tex.client.js'

const config = {
    url: 'http://tex.example.com',
    token: 'test-tex-token-0123456789abcdef-012345',
    concurrency: 2,
}

const measurement = {
    pages: 2,
    fill: [
        0.9,
        0.7,
    ],
    sizeBytes: 1000,
    fits: true,
    overfullPt: 0,
    fontsOk: true,
    blocks: [],
    warnings: [],
}

const document = {} as never

describe('the builds sent to tailor-api-tex', () => {
    afterEach(() => {
        vi.useRealTimers()
    })

    it('runs at most the slots at once, the rest in order', async () => {
        const slots = new Slots(2)
        let running = 0
        let peak = 0
        const order: number[] = []
        const task = (id: number) =>
            slots.run(async () => {
                running++
                peak = Math.max(peak, running)
                await new Promise(resolve => setTimeout(resolve, 5))
                order.push(id)
                running--
                return id
            })
        expect(
            await Promise.all(
                [
                    1,
                    2,
                    3,
                    4,
                    5,
                ].map(task),
            ),
        ).toEqual([
            1,
            2,
            3,
            4,
            5,
        ])
        expect(peak).toBe(2)
        expect(order.slice(2)).toEqual([
            3,
            4,
            5,
        ])
        expect(slots.inUse).toBe(0)
    })

    it('frees the slot when a build throws', async () => {
        const slots = new Slots(1)
        await expect(slots.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
        expect(await slots.run(async () => 'next')).toBe('next')
    })

    it('waits out a 429 of tailor-api-tex and builds once a slot is free', async () => {
        vi.useFakeTimers()
        const fetch = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(
                new Response('{"code":"RATE_LIMITED","message":"busy"}', {
                    status: 429,
                }),
            )
            .mockResolvedValueOnce(
                new Response('{"code":"RATE_LIMITED","message":"busy"}', {
                    status: 429,
                    headers: {
                        'retry-after': '3',
                    },
                }),
            )
            .mockResolvedValueOnce(Response.json(measurement))
        const client = new TailorTexClient(config)
        const measured = client.measure({
            document,
        })
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fetch).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(3_000)
        expect(await measured).toEqual(measurement)
        expect(fetch).toHaveBeenCalledTimes(3)
    })

    it('reports a renderer that stays busy as unavailable', async () => {
        vi.useFakeTimers()
        vi.spyOn(globalThis, 'fetch').mockImplementation(
            async () =>
                new Response('{"code":"RATE_LIMITED","message":"busy"}', {
                    status: 429,
                }),
        )
        const client = new TailorTexClient(config)
        const measured = client
            .measure({
                document,
            })
            .catch((error: unknown) => error)
        await vi.advanceTimersByTimeAsync(120_000)
        expect(await measured).toMatchObject({
            code: 'UNAVAILABLE',
        })
    })
})
