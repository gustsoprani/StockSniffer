import { describe, expect, it, vi } from 'vitest';
import { TRACE_URL, lookupColo, parseColo } from '../../src/scheduler/colo';

// Formato do /cdn-cgi/trace, com valores de exemplo.
const TRACE = ['fl=1f2', 'h=www.cloudflare.com', 'ip=192.0.2.1', 'ts=1797281457.1', 'colo=GRU', 'loc=BR', 'tls=TLSv1.3'].join('\n');

describe('parseColo', () => {
	it('lê o data center da linha colo=', () => {
		expect(parseColo(TRACE)).toBe('GRU');
	});

	it('sem linha colo= válida, null', () => {
		expect(parseColo('fl=1f2\nloc=BR')).toBeNull();
		expect(parseColo('<html>colo=GRU</html>')).toBeNull();
		expect(parseColo('')).toBeNull();
	});
});

describe('lookupColo', () => {
	it('busca o trace da Cloudflare e devolve o data center', async () => {
		const fetcher = vi.fn<typeof fetch>(async () => new Response(TRACE));
		expect(await lookupColo(fetcher)).toBe('GRU');
		expect(fetcher).toHaveBeenCalledWith(TRACE_URL, expect.objectContaining({ signal: expect.any(AbortSignal) }));
	});

	it('resposta de erro ou falha de rede vira null, sem lançar', async () => {
		expect(await lookupColo(async () => new Response('erro', { status: 503 }))).toBeNull();
		expect(
			await lookupColo(async () => {
				throw new TypeError('network error');
			}),
		).toBeNull();
	});

	it('desiste depois do tempo limite', async () => {
		const hang: typeof fetch = (_input, init) =>
			new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
		expect(await lookupColo(hang, 10)).toBeNull();
	});
});
