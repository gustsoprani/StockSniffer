import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { CheckDeps } from '../../src/check/deps';
import { createProduct } from '../../src/db/products';
import { createSource } from '../../src/db/sources';
import { createStore } from '../../src/db/stores';
import { runDueChecks } from '../../src/scheduler/run';
import { homeHtml } from '../check/home-html';
import { NOW } from '../db/helpers';
import nuvemshop from '../fixtures/nuvemshop-produto.html?raw';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** O que a página mostra do tamanho vigiado, o G. Os outros tamanhos ficam como na fixture. */
interface Shown {
	stock: number;
	/** Preço no Pix, em reais. */
	pix: string;
	/** Os ids da grade: `true` troca todos, como a loja que recadastra a peça. */
	recreated: boolean;
}

function pageHtml({ stock, pix, recreated }: Shown): string {
	const attribute = /data-variants="([^"]*)"/.exec(nuvemshop)![1];
	const variants = JSON.parse(attribute.replaceAll('&quot;', '"')) as Array<Record<string, unknown>>;
	for (const v of variants) {
		if (v.option0 === 'G') Object.assign(v, { stock, available: stock > 0 });
		v.price_with_payment_discount_short = `R$${pix}`;
		if (recreated) v.id = Number(v.id) + 500;
	}
	return nuvemshop.replace(attribute, JSON.stringify(variants).replaceAll('"', '&quot;'));
}

/** Do Cron ao Telegram, com o relógio pulando de um vencimento para o outro, sempre num minuto cheio. */
async function setup(shown: Shown) {
	const domain = 'loja.example';
	const store = await createStore(env.DB, { domain, adapterId: 'nuvemshop', name: 'Loja Exemplo' }, NOW);
	const product = await createProduct(env.DB, { name: 'Peça de teste', desiredSize: 'G' }, NOW);
	await createSource(
		env.DB,
		{ productId: product.id, storeId: store.id, url: `https://${domain}/produtos/peca`, sizeLabel: 'G', nextCheckAt: NOW },
		NOW,
	);
	const site = { ...shown };
	const sent: Array<{ at: number; lines: string[] }> = [];
	let at = NOW;
	// Sorteio que se espalha por [0, 1) e dá sempre a mesma sequência.
	let drawn = 0;
	const deps: CheckDeps = {
		random: () => (drawn = (drawn + 0.618) % 1),
		notify: async (message) => {
			sent.push({ at, lines: message.html.split('\n') });
		},
		fetcher: async (url) => ({
			requestedUrl: url,
			finalUrl: url,
			status: 200,
			headers: new Headers(),
			html: new URL(url).pathname === '/' ? homeHtml(40) : pageHtml(site),
		}),
	};
	const nextDue = async () => {
		const row = await env.DB.prepare(
			`SELECT MIN(at) AS at FROM (SELECT next_check_at AS at FROM sources UNION ALL
			 SELECT next_check_at FROM stores WHERE next_check_at IS NOT NULL)`,
		).first<{ at: number }>();
		return Math.ceil(row!.at / MINUTE) * MINUTE;
	};
	const run = async (ms: number) => {
		const end = at + ms;
		for (let due = await nextDue(); due < end; due = await nextDue()) {
			at = Math.max(at + MINUTE, due);
			const { errors } = await runDueChecks(env.DB, at, deps);
			expect(errors).toEqual([]);
		}
		at = end;
	};
	return { site, sent, run, now: () => at };
}

describe('runDueChecks: reposição com a peça recadastrada (v2.20)', () => {
	it('volta por 40 minutos com ids novos: o aviso chega antes de acabar e abre com "Voltou ao estoque"', async () => {
		const { site, sent, run, now } = await setup({ stock: 0, pix: '190,00', recreated: false });
		await run(5 * HOUR);
		expect(sent).toEqual([]);

		const back = now();
		Object.assign(site, { stock: 4, recreated: true });
		await run(40 * MINUTE);
		expect(sent).toHaveLength(1);
		expect(sent[0].lines[1]).toBe('Voltou ao estoque');
		expect(sent[0].at - back).toBeLessThan(40 * MINUTE);

		// Acabou: nada a dizer, e os ids novos seguem como a referência.
		site.stock = 0;
		await run(DAY);
		expect(sent).toHaveLength(1);
	}, 30_000);
});

describe('runDueChecks: segunda promoção depois de um pico (v2.20)', () => {
	it('a promoção que vai e volta em poucos dias avisa uma vez; a de depois avisa pelo preço daquela semana', async () => {
		const { site, sent, run } = await setup({ stock: 9, pix: '190,00', recreated: false });
		await run(12 * HOUR);
		site.pix = '110,00';
		await run(12 * HOUR);
		expect(sent.map((m) => m.lines[1])).toEqual([
			'O preço no Pix caiu 42% em relação à referência: de R$ 190,00 para R$ 110,00, o menor desde o início do monitoramento',
		]);

		site.pix = '190,00';
		await run(DAY);
		site.pix = '110,00';
		await run(6 * HOUR);
		expect(sent).toHaveLength(1);

		site.pix = '190,00';
		await run(7 * DAY + 12 * HOUR);
		expect(sent).toHaveLength(1);
		site.pix = '130,00';
		await run(2 * HOUR);
		expect(sent.slice(1).map((m) => m.lines[1])).toEqual(['O preço no Pix caiu 32% em relação à referência: de R$ 190,00 para R$ 130,00']);
	}, 30_000);
});
