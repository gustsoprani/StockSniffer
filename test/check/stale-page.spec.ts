import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { stalePageAt } from '../../src/check/deps';
import { getSource } from '../../src/db/sources';
import { FetchError, type PageFetcher } from '../../src/fetcher';
import { handleUpdate } from '../../src/telegram/commands';
import type { TelegramMessage } from '../../src/telegram/client';
import { NOW, seed } from '../db/helpers';
import partial from '../fixtures/uoou-produto-parcial.html?raw';
import { CHAT_ID, fakeBot, messageUpdate } from '../telegram/helpers';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** A peça da fixture, saída do cache da loja há `minutes` minutos; sem número, a resposta não diz a idade. */
function aged(minutes?: number, html = partial): PageFetcher {
	const headers = new Headers(minutes === undefined ? {} : { age: String(minutes * 60) });
	return async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers, html });
}

const pixAt = (text: string) => partial.replaceAll('R$ 190,00', text);

/** Uma checagem com o alerta guardado em vez de mandado. */
async function check(sourceId: number, now: number, fetcher: PageFetcher) {
	const sent: TelegramMessage[] = [];
	const report = await checkSource(env.DB, sourceId, now, { fetcher, random: () => 0.5, notify: async (m) => void sent.push(m) });
	return { report, lines: sent.flatMap((m) => m.html.split('\n')) };
}

async function cardLines(productId: number, now: number): Promise<string[]> {
	const telegram = fakeBot();
	const unused = async () => {
		throw new Error('o /status não checa a loja');
	};
	const checker = { checkOne: unused, preview: unused, visitSettled: unused };
	await handleUpdate(messageUpdate(`/status ${productId}`), { db: env.DB, bot: telegram.bot, checker, chatId: CHAT_ID, now });
	return telegram.sent[0].html.split('\n');
}

const pageAt = async (sourceId: number) => (await getSource(env.DB, sourceId))?.pageAt;
const isStaleLine = (line: string) => line.startsWith('A loja entregou uma página');

describe('stalePageAt', () => {
	it.each([
		['59 min', '3540', null],
		['1 h certa', '3600', null],
		['61 min', '3660', NOW - 61 * MINUTE],
		['idade que não é número', 'velha', null],
	])('%s', (_, age, expected) => {
		expect(stalePageAt(new Headers({ age }), NOW)).toBe(expected);
	});

	it('sem o header, a página conta como nova', () => {
		expect(stalePageAt(new Headers(), NOW)).toBeNull();
	});
});

describe('página que saiu velha do cache da loja', () => {
	it('com mais de 1 h, o alerta e o cartão dizem de que hora ela é', async () => {
		const { product, source } = await seed(env.DB);
		await check(source.id, NOW, aged());
		const { lines } = await check(source.id, NOW + HOUR, aged(185, pixAt('R$ 160,00')));
		// 10h menos 3h05.
		expect(lines.at(-1)).toBe('A loja entregou uma página das 06:55');
		expect(await pageAt(source.id)).toBe(NOW + HOUR - 185 * MINUTE);
		expect(await cardLines(product.id, NOW + HOUR)).toContain('A loja entregou uma página das 06:55');
	});

	it('com até 1 h, ninguém fala nada', async () => {
		const { product, source } = await seed(env.DB);
		await check(source.id, NOW, aged());
		const { lines } = await check(source.id, NOW + HOUR, aged(59, pixAt('R$ 160,00')));
		expect(lines.length).toBeGreaterThan(0);
		expect(lines.filter(isStaleLine)).toEqual([]);
		expect(await pageAt(source.id)).toBeNull();
		expect((await cardLines(product.id, NOW + HOUR)).filter(isStaleLine)).toEqual([]);
	});

	it('a linha sai do cartão quando a loja entrega uma página nova', async () => {
		const { product, source } = await seed(env.DB);
		await check(source.id, NOW, aged(120));
		expect((await cardLines(product.id, NOW)).filter(isStaleLine)).toHaveLength(1);
		await check(source.id, NOW + HOUR, aged(1));
		expect((await cardLines(product.id, NOW + HOUR)).filter(isStaleLine)).toEqual([]);
	});

	it('se a última checagem falhou, o cartão mostra o erro, e não a hora da página de antes', async () => {
		const { product, source } = await seed(env.DB);
		await check(source.id, NOW, aged(120));
		await check(source.id, NOW + HOUR, async () => {
			throw new FetchError('network', 'rede caiu');
		});
		const lines = await cardLines(product.id, NOW + HOUR);
		expect(lines).toContain('Erro: rede caiu');
		expect(lines.filter(isStaleLine)).toEqual([]);
	});

	it('a leitura que espera a segunda também guarda a hora, e o alerta que não saiu também', async () => {
		const { source } = await seed(env.DB);
		await check(source.id, NOW, aged());
		const jump = await check(source.id, NOW + HOUR, aged(90, pixAt('R$ 66,90')));
		expect(jump.report.jump).toEqual({ type: 'price_drop', confirmed: false });
		expect(await pageAt(source.id)).toBe(NOW + HOUR - 90 * MINUTE);

		const refused = async () => {
			throw new Error('o Telegram não respondeu');
		};
		const at = NOW + 2 * HOUR;
		await checkSource(env.DB, source.id, at, { fetcher: aged(75, pixAt('R$ 160,00')), random: () => 0.5, notify: refused });
		expect(await getSource(env.DB, source.id)).toMatchObject({ notifyAttempts: 1, pageAt: at - 75 * MINUTE });
	});
});
