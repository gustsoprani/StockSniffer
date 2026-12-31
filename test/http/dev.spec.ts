import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { type CheckDeps, type CheckReport, checkSource } from '../../src/check/check-source';
import { type StoreCheckReport, checkStore } from '../../src/check/check-store';
import { type RouterDeps, type RouterEnv, handleRequest } from '../../src/http/router';
import type { RunReport } from '../../src/scheduler/run';
import { runDailyReport } from '../../src/report/run';
import type { Notifier, TelegramMessage, WebhookInfo } from '../../src/telegram/client';
import { NOW, seed } from '../db/helpers';
import { runDue } from '../scheduler/helpers';
import partial from '../fixtures/uoou-produto-parcial.html?raw';

/** Valor de teste, não é segredo de verdade. */
const TOKEN = 'token-de-teste-'.padEnd(40, 'x');

const CHECK_DEPS: CheckDeps = {
	fetcher: async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: partial }),
	random: () => 0.5,
};

const WEBHOOK_OK: WebhookInfo = {
	url: 'https://example.com/telegram/webhook',
	pendingUpdateCount: 0,
	lastErrorAt: null,
	lastErrorMessage: null,
};

/** Mensagens da tarefa diária. */
const DAILY_SENT = {
	messages: [] as TelegramMessage[],
	notify: (async (message) => {
		DAILY_SENT.messages.push(message);
	}) as Notifier,
};

/** O Checker roda aqui mesmo, com o buscador falso, em vez de no Durable Object. */
const CHECKER: RouterDeps['checker'] = {
	checkOne: (sourceId, now) => checkSource(env.DB, sourceId, now, CHECK_DEPS),
	checkStoreOne: (storeId, now) => checkStore(env.DB, storeId, now, CHECK_DEPS),
	runDue: (now) => runDue(now, CHECK_DEPS),
	runDaily: (now, weekly) => runDailyReport(env.DB, now, { notify: DAILY_SENT.notify, webhookInfo: async () => WEBHOOK_OK }, { weekly }),
	preview: async () => {
		throw new Error('as rotas /dev não usam a prévia');
	},
	visitSettled: async () => {},
	receiveUpdate: async () => {
		throw new Error('as rotas /dev não recebem updates');
	},
};

const noMessages = async () => {
	throw new Error('este teste não manda mensagem');
};

const DEPS: RouterDeps = {
	checker: CHECKER,
	now: () => NOW,
	notify: noMessages,
};

function devEnv(overrides: Partial<RouterEnv> = {}): RouterEnv {
	return { DB: env.DB, CHECKER: env.CHECKER, DEV_ROUTES: '1', DEV_TOKEN: TOKEN, ...overrides };
}

function request(path: string, { method = 'POST', token }: { method?: string; token?: string } = {}): Request {
	const headers = token === undefined ? undefined : { Authorization: `Bearer ${token}` };
	return new Request(`https://example.com${path}`, { method, headers });
}

describe('rotas /dev/*', () => {
	it('checa a fonte e devolve o resultado', async () => {
		const { source } = await seed(env.DB);
		const response = await handleRequest(request(`/dev/check/${source.id}`, { token: TOKEN }), devEnv(), DEPS);
		expect(response.status).toBe(200);
		const report = await response.json<CheckReport>();
		expect(report).toMatchObject({ sourceId: source.id, outcome: 'ok', state: { priceCents: 20000 } });
	});

	it('/dev/store/:id checa a home da loja', async () => {
		const { store } = await seed(env.DB);
		const response = await handleRequest(request(`/dev/store/${store.id}`, { token: TOKEN }), devEnv(), DEPS);
		expect(response.status).toBe(200);
		// O buscador falso devolve a fixture de produto também para a home; reduzida, ela não tem links. Sem peça suspeita, a loja não fecha.
		expect(await response.json<StoreCheckReport>()).toMatchObject({ storeId: store.id, verdict: 'closed', change: 'none' });
		expect((await handleRequest(request('/dev/store/999', { token: TOKEN }), devEnv(), DEPS)).status).toBe(404);
		expect((await handleRequest(request(`/dev/store/${store.id}`, { method: 'GET', token: TOKEN }), devEnv(), DEPS)).status).toBe(405);
	});

	it('/dev/run roda uma execução do agendador', async () => {
		const { source } = await seed(env.DB);
		const response = await handleRequest(request('/dev/run', { token: TOKEN }), devEnv(), DEPS);
		expect(response.status).toBe(200);
		const report = await response.json<RunReport>();
		expect(report.checked).toMatchObject([{ sourceId: source.id, outcome: 'ok' }]);
		expect(report.errors).toEqual([]);
	});

	it('/dev/resumo manda o resumo semanal em qualquer dia', async () => {
		await seed(env.DB);
		DAILY_SENT.messages.length = 0;
		const response = await handleRequest(request('/dev/resumo', { token: TOKEN }), devEnv(), DEPS);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ sent: 'weekly' });
		expect(DAILY_SENT.messages).toHaveLength(1);
		expect(DAILY_SENT.messages[0]).toMatchObject({ silent: true });
		expect(DAILY_SENT.messages[0].html).toContain('<b>Resumo da semana</b>');
		expect((await handleRequest(request('/dev/resumo', { method: 'GET', token: TOKEN }), devEnv(), DEPS)).status).toBe(405);
	});

	it('/dev/telegram manda as mensagens de exemplo, na ordem', async () => {
		const sent: TelegramMessage[] = [];
		const notify: Notifier = async (message) => {
			sent.push(message);
		};
		const response = await handleRequest(request('/dev/telegram', { token: TOKEN }), devEnv(), { ...DEPS, notify });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ sent: 17 });
		expect(sent).toHaveLength(17);
		expect(sent[0].html).toContain('Teste do StockSniffer');
		expect(sent.map((m) => m.html.split('\n')[0])).toEqual([
			'<b>Teste do StockSniffer</b>',
			'<b>Calça de exemplo</b>',
			'<b>Calça de exemplo</b>',
			'<b>Calça de exemplo</b>',
			'<b>Calça de exemplo</b>',
			'<b>Calça de exemplo</b>',
			'<b>Fonte com problema: Calça de exemplo</b>',
			'<b>Fonte com problema: Calça de exemplo</b>',
			'<b>Loja bloqueando o robô: Loja Exemplo</b>',
			'<b>Loja fechou: Loja Exemplo</b>',
			'<b>Loja reabriu: Loja Exemplo</b>',
			expect.stringMatching(/^O Telegram voltou a aceitar meus avisos\./),
			'<b>Robô com problema</b>',
			'<b>Calça de exemplo</b>',
			'<b>6 produtos</b> · 3 com o seu tamanho',
			'<b>Histórico: #0 Calça de exemplo</b>',
			expect.stringMatching(/^<b>Checado agora<\/b>/),
		]);
		expect(sent.map((m) => m.photoUrl !== undefined)).toEqual([false, true, true, ...Array(14).fill(false)]);
		expect(sent[3].html).toContain('Não consegui conferir a moeda');
		expect(sent[5].html).toContain('nenhum tamanho em comum (antes: 40, 42, 44; agora: P, M, G)');
		expect(sent[5].buttons?.at(-1)).toEqual([{ text: 'Manter', callbackData: 'keep:0' }]);
		// Fonte com dois tamanhos: cada um com o seu estoque.
		expect(sent[13].html).toContain('Tamanhos: M 4 unidades · G esgotado');
		// O histórico: os dias iguais numa linha, e as duas mudanças do mesmo dia separadas.
		expect(sent[15].html.split('\n').filter((line) => line.includes(' · Pix '))).toHaveLength(4);
		expect(sent[15].richHtml?.match(/<tr>/g)).toHaveLength(5);
		// O cartão do painel: a foto como prévia de link, para a mensagem poder ser editada no lugar.
		expect(sent[16]).toMatchObject({ previewUrl: 'https://placehold.co/600x800.jpg' });
		expect(sent[16]).not.toHaveProperty('photoUrl');
		expect((await handleRequest(request('/dev/telegram', { method: 'GET', token: TOKEN }), devEnv(), DEPS)).status).toBe(405);
	});

	it('/dev/telegram?photo= troca a foto do cartão do painel, para testar uma foto de loja antes do deploy', async () => {
		const sent: TelegramMessage[] = [];
		const notify: Notifier = async (message) => {
			sent.push(message);
		};
		const photo = 'https://cdn.loja.example/foto.jpg';
		await handleRequest(request(`/dev/telegram?photo=${encodeURIComponent(photo)}`, { token: TOKEN }), devEnv(), { ...DEPS, notify });
		expect(sent.at(-1)?.previewUrl).toBe(photo);
		sent.length = 0;
		await handleRequest(request('/dev/telegram?photo=javascript:alert(1)', { token: TOKEN }), devEnv(), { ...DEPS, notify });
		expect(sent.at(-1)?.previewUrl).toBe('https://placehold.co/600x800.jpg');
	});

	it('/dev/telegram para na primeira falha e devolve o erro', async () => {
		let calls = 0;
		const notify: Notifier = async () => {
			if (++calls === 3) throw new Error('o Telegram recusou a mensagem (HTTP 400): Bad Request');
		};
		const response = await handleRequest(request('/dev/telegram', { token: TOKEN }), devEnv(), { ...DEPS, notify });
		expect(response.status).toBe(502);
		expect(await response.json()).toEqual({ sent: 2, error: 'o Telegram recusou a mensagem (HTTP 400): Bad Request' });
	});

	it.each([['0'], [undefined]])('DEV_ROUTES=%s: 404, mesmo com o token certo', async (devRoutes) => {
		const { source } = await seed(env.DB);
		const off = devEnv({ DEV_ROUTES: devRoutes });
		expect((await handleRequest(request(`/dev/check/${source.id}`, { token: TOKEN }), off, DEPS)).status).toBe(404);
		expect((await handleRequest(request('/dev/run', { token: TOKEN }), off, DEPS)).status).toBe(404);
	});

	it('sem o header, ou com token errado: 401', async () => {
		const { source } = await seed(env.DB);
		const path = `/dev/check/${source.id}`;
		expect((await handleRequest(request(path), devEnv(), DEPS)).status).toBe(401);
		expect((await handleRequest(request(path, { token: `${TOKEN}y` }), devEnv(), DEPS)).status).toBe(401);
		expect((await handleRequest(request(path, { token: 'errado' }), devEnv(), DEPS)).status).toBe(401);
		expect((await handleRequest(request('/dev/run'), devEnv(), DEPS)).status).toBe(401);
	});

	it('sem DEV_TOKEN, ou com token curto demais, ninguém entra', async () => {
		const { source } = await seed(env.DB);
		const path = `/dev/check/${source.id}`;
		expect((await handleRequest(request(path, { token: '' }), devEnv({ DEV_TOKEN: undefined }), DEPS)).status).toBe(401);
		expect((await handleRequest(request(path, { token: 'change_me' }), devEnv({ DEV_TOKEN: 'change_me' }), DEPS)).status).toBe(401);
	});

	it('401 vem antes do 404: sem token não dá para descobrir quais rotas existem', async () => {
		expect((await handleRequest(request('/dev/qualquer'), devEnv(), DEPS)).status).toBe(401);
		expect((await handleRequest(request('/dev/qualquer', { token: TOKEN }), devEnv(), DEPS)).status).toBe(404);
	});

	it('fonte inexistente: 404', async () => {
		expect((await handleRequest(request('/dev/check/999', { token: TOKEN }), devEnv(), DEPS)).status).toBe(404);
	});

	it.each([['/dev/check/1'], ['/dev/run']])('GET em %s: 405', async (path) => {
		await seed(env.DB);
		const response = await handleRequest(request(path, { method: 'GET', token: TOKEN }), devEnv(), DEPS);
		expect(response.status).toBe(405);
		expect(response.headers.get('Allow')).toBe('POST');
	});
});
