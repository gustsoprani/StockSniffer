import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_BODY_BYTES, MAX_REDIRECTS, PHOTO_MAX_BYTES, USER_AGENT } from '../src/config';
import { FetchError, fetchPage, photoExists } from '../src/fetcher';

const PRODUCT_URL = 'https://www.loja-exemplo.com.br/produto/calca';

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

/** Troca o fetch global; o fetchPage chama o fetch do Worker, então os testes não acessam a rede. */
function mockFetch(handler: Handler) {
	return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => handler(String(input), init ?? {}));
}

function redirect(location: string, status = 301): Response {
	return new Response(null, { status, headers: { Location: location } });
}

async function expectFetchError(promise: Promise<unknown>, kind: FetchError['kind']) {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(FetchError);
	expect((error as FetchError).kind).toBe(kind);
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('fetchPage', () => {
	it('devolve status, HTML, cabeçalhos e a URL final', async () => {
		mockFetch(() => new Response('<html>oi</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
		const page = await fetchPage(PRODUCT_URL);
		expect(page).toMatchObject({ requestedUrl: PRODUCT_URL, finalUrl: PRODUCT_URL, status: 200, html: '<html>oi</html>' });
		expect(page.headers.get('content-type')).toBe('text/html');
	});

	it('se identifica com nome e link e não deixa o fetch seguir redirecionamentos sozinho', async () => {
		const spy = mockFetch(() => new Response('ok'));
		await fetchPage(PRODUCT_URL);
		const init = spy.mock.calls[0][1] ?? {};
		const headers = new Headers(init.headers);
		expect(headers.get('User-Agent')).toBe(USER_AGENT);
		// O link muda em cada cópia do robô; o formato fica, porque é por ele que a loja sabe quem visita.
		expect(USER_AGENT).toMatch(/^\S+\/[\d.]+ \(\+https:\/\/\S+\)$/);
		expect(headers.get('Accept-Language')).toMatch(/^pt-BR/);
		expect(init.redirect).toBe('manual');
	});

	it('segue redirecionamentos, inclusive com Location relativo, e guarda a URL final', async () => {
		const spy = mockFetch((url) => {
			if (url === PRODUCT_URL) return redirect('/acesso', 302);
			if (url === 'https://www.loja-exemplo.com.br/acesso') return redirect('https://loja-exemplo.com.br/senha', 307);
			return new Response('<title>Senha</title>');
		});
		const page = await fetchPage(PRODUCT_URL);
		expect(page.requestedUrl).toBe(PRODUCT_URL);
		expect(page.finalUrl).toBe('https://loja-exemplo.com.br/senha');
		expect(page.html).toBe('<title>Senha</title>');
		expect(spy).toHaveBeenCalledTimes(3);
	});

	it('devolve 3xx sem Location como página, sem seguir', async () => {
		mockFetch(() => new Response('estranho', { status: 302 }));
		const page = await fetchPage(PRODUCT_URL);
		expect(page.status).toBe(302);
		expect(page.finalUrl).toBe(PRODUCT_URL);
	});

	it('devolve 404 e 503 como página, sem lançar erro', async () => {
		mockFetch(() => new Response('não achei', { status: 404 }));
		expect((await fetchPage(PRODUCT_URL)).status).toBe(404);
		vi.restoreAllMocks();
		mockFetch(() => new Response('fora do ar', { status: 503 }));
		expect((await fetchPage(PRODUCT_URL)).status).toBe(503);
	});

	it(`desiste depois de ${MAX_REDIRECTS} redirecionamentos`, async () => {
		const spy = mockFetch((url) => redirect(`${url}x`));
		await expectFetchError(fetchPage(PRODUCT_URL), 'redirect');
		expect(spy).toHaveBeenCalledTimes(MAX_REDIRECTS + 1);
	});

	it('Location inválido é erro de redirecionamento', async () => {
		mockFetch(() => redirect('http://[endereco-quebrado'));
		await expectFetchError(fetchPage(PRODUCT_URL), 'redirect');
	});

	it('falha de conexão vira FetchError de rede', async () => {
		mockFetch(() => Promise.reject(new TypeError('Network connection lost.')));
		await expectFetchError(fetchPage(PRODUCT_URL), 'network');
	});

	it('sem resposta dentro do tempo vira FetchError de timeout', async () => {
		mockFetch(
			(_url, init) =>
				new Promise((_resolve, reject) => {
					init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
				}),
		);
		await expectFetchError(fetchPage(PRODUCT_URL, 20), 'timeout');
	});

	it('corpo acima do limite é erro, e o resto não é baixado', async () => {
		let sent = 0;
		const chunk = new Uint8Array(1024 * 1024).fill(97);
		const cancel = vi.fn();
		const endless = () =>
			new ReadableStream<Uint8Array>({
				pull(controller) {
					sent += chunk.byteLength;
					controller.enqueue(chunk);
				},
				cancel,
			});
		mockFetch(() => new Response(endless()));
		await expectFetchError(fetchPage(PRODUCT_URL), 'too_large');
		expect(cancel).toHaveBeenCalled();
		expect(sent).toBeLessThan(2 * MAX_BODY_BYTES);
	});

	it('corpo no limite passa', async () => {
		mockFetch(() => new Response('a'.repeat(MAX_BODY_BYTES)));
		expect((await fetchPage(PRODUCT_URL)).html).toHaveLength(MAX_BODY_BYTES);
	});

	it('letra acentuada dividida entre dois pedaços do corpo chega inteira', async () => {
		const bytes = new TextEncoder().encode('calça');
		mockFetch(
			() =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(bytes.slice(0, 4));
							controller.enqueue(bytes.slice(4));
							controller.close();
						},
					}),
				),
		);
		expect((await fetchPage(PRODUCT_URL)).html).toBe('calça');
	});

	it('resposta sem corpo vira texto vazio', async () => {
		mockFetch(() => new Response(null, { status: 404 }));
		expect((await fetchPage(PRODUCT_URL)).html).toBe('');
	});

	it('cancela o timeout quando a busca termina', async () => {
		const spy = mockFetch(() => new Response('ok'));
		await fetchPage(PRODUCT_URL, 20);
		const { signal } = spy.mock.calls[0][1] ?? {};
		expect(signal).toBeInstanceOf(AbortSignal);
		await new Promise((resolve) => setTimeout(resolve, 60));
		// Num Durable Object, um timer pendente segura o evento até disparar.
		expect(signal?.aborted).toBe(false);
	});
});

describe('photoExists', () => {
	const PHOTO_URL = 'https://cdn.example/calca.jpg';
	const photo = (type: string, bytes = 90_000, status = 200) =>
		new Response(null, { status, headers: { 'Content-Type': type, 'Content-Length': String(bytes) } });

	it('pergunta com HEAD, identificado como o robô e sem seguir redirecionamento', async () => {
		const spy = mockFetch(() => photo('image/jpeg'));
		expect(await photoExists(PHOTO_URL)).toBe(true);
		const [url, init] = spy.mock.calls[0];
		expect(url).toBe(PHOTO_URL);
		expect(init).toMatchObject({ method: 'HEAD', redirect: 'manual' });
		expect(new Headers(init?.headers).get('User-Agent')).toMatch(/^StockSniffer\//);
	});

	it.each([
		['.png', () => photo('image/png'), true],
		['no limite do Telegram', () => photo('image/jpeg', PHOTO_MAX_BYTES), true],
		['acima do limite do Telegram', () => photo('image/jpeg', PHOTO_MAX_BYTES + 1), false],
		['formato que o Telegram não mostra', () => photo('image/webp'), false],
		['403, a resposta da CDN para o formato que ela não tem', () => photo('application/xml', 200, 403), false],
		['403 com tipo de foto', () => photo('image/jpeg', 200, 403), false],
		['404', () => photo('text/html', 200, 404), false],
		['redirecionamento', () => redirect('https://cdn.example/sem-foto.jpg'), false],
	])('%s', async (_, reply, expected) => {
		mockFetch(reply);
		expect(await photoExists(PHOTO_URL)).toBe(expected);
	});

	it.each([500, 503, 429])('HTTP %i não diz se a foto existe', async (status) => {
		mockFetch(() => photo('image/jpeg', 200, status));
		await expectFetchError(photoExists(PHOTO_URL), 'network');
	});

	it('sem resposta, nem por erro de rede nem por demora, também não', async () => {
		mockFetch(() => Promise.reject(new TypeError('rede caiu')));
		await expectFetchError(photoExists(PHOTO_URL), 'network');
		mockFetch((_, init) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('abortado')))));
		await expectFetchError(photoExists(PHOTO_URL, 20), 'timeout');
	});
});
