import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { getActiveAlert, listActiveAlertTypes, openAlert } from '../../src/db/alerts';
import { getProduct } from '../../src/db/products';
import { createSource, getSource, saveCheckSuccess } from '../../src/db/sources';
import type { InlineButton } from '../../src/telegram/client';
import { handleUpdate } from '../../src/telegram/commands';
import type { BotContext } from '../../src/telegram/context';
import { NOW, seed } from '../db/helpers';
import { CHAT_ID, callbackUpdate, fakeBot } from './helpers';

const DAY = 24 * 60 * 60 * 1000;

function setup(onSettle: (sourceId: number) => Promise<void> = async () => {}) {
	const telegram = fakeBot();
	const ctx: BotContext = {
		db: env.DB,
		bot: telegram.bot,
		checker: {
			checkOne: async () => {
				throw new Error('este teste não checa');
			},
			preview: async () => {
				throw new Error('este teste não checa');
			},
			visitSettled: onSettle,
		},
		chatId: CHAT_ID,
		now: NOW,
	};
	return { ...telegram, click: (data: string, buttons?: InlineButton[][]) => handleUpdate(callbackUpdate(data, buttons), ctx) };
}

/** Fonte do 42, que sumiu da página: checada, com o aviso aberto e o estoque baixo ativo. */
async function seedMissing() {
	const seeded = await seed(env.DB);
	const { source } = seeded;
	const state = { priceCents: 20000, pixPriceCents: 19000, listPriceCents: null, available: false, stock: null };
	const anchor = { pixCents: 19000, cardCents: 20000 };
	await saveCheckSuccess(env.DB, source.id, { state, nextCheckAt: NOW + DAY, sizeMissingSince: NOW - 2 * DAY, anchor }, NOW - DAY);
	const key = { subjectType: 'source' as const, subjectId: source.id };
	await openAlert(env.DB, { ...key, type: 'size_missing' }, '42', NOW - DAY);
	await openAlert(env.DB, { ...key, type: 'low_stock' }, '1', NOW - 3 * DAY);
	await openAlert(env.DB, { ...key, type: 'source_failing' }, 'blocked', NOW - 3 * DAY);
	const buttons: InlineButton[][] = [
		[
			{ text: 'Abrir na loja', url: source.url },
			{ text: 'Pausar', callbackData: `pause:${seeded.product.id}` },
		],
		[
			{ text: 'G', callbackData: `size:${source.id}:G` },
			{ text: 'GG', callbackData: `size:${source.id}:GG` },
		],
		[{ text: 'Manter', callbackData: `keep:${source.id}` }],
	];
	return { ...seeded, buttons };
}

describe('aviso de tamanho sumido: botões', () => {
	it('tocar num tamanho troca o sumido por ele, apaga o estado e marca a checagem para agora', async () => {
		const { product, source, buttons } = await seedMissing();
		const { click, answers, edits } = setup();
		await click(`size:${source.id}:G`, buttons);

		expect(await getSource(env.DB, source.id)).toMatchObject({
			sizeLabel: 'G',
			priceCents: null,
			pixPriceCents: null,
			available: null,
			sizeMissingSince: null,
			// A âncora do tamanho antigo também sai: a primeira checagem do novo começa a dele.
			anchorPixCents: null,
			anchorCardCents: null,
			nextCheckAt: NOW,
		});
		expect((await getProduct(env.DB, product.id))?.desiredSize).toBe('G');
		// Os alertas presos ao tamanho encerram; o de fonte com problema fica.
		expect(await listActiveAlertTypes(env.DB, 'source', source.id)).toEqual(new Set(['source_failing']));
		expect(answers.at(-1)?.text).toBe('Pronto: agora o robô vigia o tamanho G. A próxima checagem sai em seguida, já com a troca.');
		expect(edits.at(-1)?.buttons).toEqual([
			buttons[0],
			[
				{ text: '✓ G', callbackData: `size:${source.id}:G` },
				{ text: 'GG', callbackData: `size:${source.id}:GG` },
			],
		]);
	});

	it('espera a visita em andamento: o estado que ela grava não fica por cima da troca', async () => {
		const { source, buttons } = await seedMissing();
		const state = { priceCents: 20000, pixPriceCents: 19000, listPriceCents: null, available: false, stock: null };
		const settled: number[] = [];
		const { click } = setup(async (id) => {
			settled.push(id);
			await saveCheckSuccess(env.DB, id, { state, nextCheckAt: NOW + DAY, sizeMissingSince: null }, NOW);
		});
		await click(`size:${source.id}:G`, buttons);
		expect(await getSource(env.DB, source.id)).toMatchObject({ sizeLabel: 'G', priceCents: null, nextCheckAt: NOW });
		expect(settled).toEqual([source.id]);
	});

	it('outro toque acrescenta mais um tamanho, e o mesmo de novo não muda nada', async () => {
		const { source, buttons } = await seedMissing();
		const { click, answers } = setup();
		await click(`size:${source.id}:G`, buttons);
		await click(`size:${source.id}:GG`, buttons);
		expect((await getSource(env.DB, source.id))?.sizeLabel).toBe('G|GG');
		expect(answers.at(-1)?.text).toBe('Pronto: agora o robô vigia os tamanhos G, GG. A próxima checagem sai em seguida, já com a troca.');

		await click(`size:${source.id}:gg`, buttons);
		expect(answers.at(-1)?.text).toBe('O tamanho gg já está sendo vigiado.');
		expect((await getSource(env.DB, source.id))?.sizeLabel).toBe('G|GG');
	});

	it('Manter só tira os botões de tamanho', async () => {
		const { source, buttons } = await seedMissing();
		const { click, answers, edits } = setup();
		await click(`keep:${source.id}`, buttons);
		expect(edits.at(-1)?.buttons).toEqual([buttons[0]]);
		expect(answers.at(-1)?.text).toBe('Certo: o tamanho 42 continua vigiado e conta como esgotado até voltar à página.');
		expect(await getSource(env.DB, source.id)).toMatchObject({ sizeLabel: '42', sizeMissingSince: NOW - 2 * DAY });
		expect(await getActiveAlert(env.DB, { subjectType: 'source', subjectId: source.id, type: 'size_missing' })).not.toBeNull();
	});

	it('Manter com vários tamanhos sumidos fala no plural', async () => {
		const { source, buttons } = await seedMissing();
		await env.DB.prepare(`UPDATE alerts SET value = '42|44' WHERE type = 'size_missing'`).run();
		const { click, answers } = setup();
		await click(`keep:${source.id}`, buttons);
		expect(answers.at(-1)?.text).toBe('Certo: os tamanhos 42, 44 continuam vigiados e contam como esgotados até voltarem à página.');
	});

	it('produto com outra fonte: o tamanho do produto fica como estava', async () => {
		const { product, store, source, buttons } = await seedMissing();
		await createSource(
			env.DB,
			{ productId: product.id, storeId: store.id, url: 'https://www.loja-exemplo.com.br/outra', sizeLabel: '42' },
			NOW,
		);
		const { click } = setup();
		await click(`size:${source.id}:G`, buttons);
		expect((await getSource(env.DB, source.id))?.sizeLabel).toBe('G');
		expect((await getProduct(env.DB, product.id))?.desiredSize).toBe('42');
	});

	it('fonte apagada: só responde', async () => {
		const { click, answers, edits } = setup();
		await click('size:999:G');
		expect(answers).toEqual([{ callbackId: 'clique-1', text: 'Essa fonte não existe mais.' }]);
		expect(edits).toEqual([]);
	});
});
