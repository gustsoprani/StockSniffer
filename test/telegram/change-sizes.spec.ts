import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { PENDING_ACTION_TTL_MS } from '../../src/config';
import { listActiveAlertTypes, openAlert } from '../../src/db/alerts';
import { getPendingAction } from '../../src/db/pending';
import { getProduct, setProductActive, setTargetPrice } from '../../src/db/products';
import { insertSnapshot, listRecentSnapshots } from '../../src/db/snapshots';
import { changeSourceSize, createSource, getSource, saveCheckSuccess } from '../../src/db/sources';
import type { InlineButton } from '../../src/telegram/client';
import { type BotContext, handleUpdate } from '../../src/telegram/commands';
import { NOW, seed } from '../db/helpers';
import { CHAT_ID, callbackUpdate, fakeBot, messageUpdate } from './helpers';

const MINUTE = 60 * 1000;
const STATE = { priceCents: 20000, pixPriceCents: null, listPriceCents: null, available: true, stock: 5 };
const SIZES = [
	{ label: '40', available: false, stock: 0 },
	{ label: '42', available: true, stock: 5 },
	{ label: '44', available: true, stock: 1 },
];

function setup(onSettle: (sourceId: number) => Promise<void> = async () => {}) {
	const telegram = fakeBot();
	const notUsed = async () => {
		throw new Error('a troca de tamanhos não visita a loja');
	};
	const ctx: BotContext = {
		db: env.DB,
		bot: telegram.bot,
		checker: { checkOne: notUsed, preview: notUsed, visitSettled: onSettle },
		chatId: CHAT_ID,
		now: NOW,
	};
	return {
		...telegram,
		ctx,
		run: (text: string) => handleUpdate(messageUpdate(text), ctx),
		click: (data: string, buttons?: InlineButton[][]) => handleUpdate(callbackUpdate(data, buttons), ctx),
	};
}

/** Peça com o 42 vigiado, checada há 30 min, com preço-alvo e estoque baixo avisado. */
async function seedChecked() {
	const seeded = await seed(env.DB);
	const { product, source } = seeded;
	const at = NOW - 30 * MINUTE;
	await insertSnapshot(env.DB, { sourceId: source.id, checkedAt: at, ...STATE, sizes: SIZES });
	await saveCheckSuccess(env.DB, source.id, { state: STATE, nextCheckAt: NOW + 20 * MINUTE, sizeMissingSince: null }, at);
	await setTargetPrice(env.DB, product.id, 15000);
	await openAlert(env.DB, { subjectType: 'source', subjectId: source.id, type: 'low_stock' }, '1', at);
	return seeded;
}

function tokenOf(buttons: InlineButton[][] | undefined): string {
	const data = buttons?.flat().find((b) => 'callbackData' in b)?.callbackData ?? '';
	const match = /^chg:([0-9a-f]{8}):/.exec(data);
	if (!match) throw new Error(`sem botão da troca: ${data}`);
	return match[1];
}

describe('/tamanhos', () => {
	it('sem o número, mostra as peças; o toque abre a escolha com os tamanhos de hoje marcados', async () => {
		const { product } = await seedChecked();
		const s = setup();
		await s.run('/tamanhos');
		expect(s.sent[0]).toEqual({
			html: 'Qual produto para o /tamanhos?',
			buttons: [[{ text: `#${product.id} Calça de teste`, callbackData: `cmd:tamanhos:${product.id}` }]],
		});

		await s.click(`cmd:tamanhos:${product.id}`);
		const token = tokenOf(s.sent[1].buttons);
		expect(s.sent[1]).toEqual({
			html: [
				`<b>#${product.id} Calça de teste</b>`,
				'Loja Exemplo · hoje: tamanho 42',
				'',
				'Marque os tamanhos que quer vigiar e toque em Salvar. O estoque é o da leitura de 30/11 às 08:30.',
			].join('\n'),
			buttons: [
				[
					{ text: '40 · esgotado', callbackData: `chg:${token}:0` },
					{ text: '✓ 42 · 5 un.', callbackData: `chg:${token}:1` },
				],
				[{ text: '44 · 1 un.', callbackData: `chg:${token}:2` }],
				[
					{ text: 'Salvar', callbackData: `chg:${token}:done` },
					{ text: 'Cancelar', callbackData: `chg:${token}:cancel` },
				],
			],
		});
	});

	it('troca o tamanho e mantém o histórico, o preço-alvo e o número da peça', async () => {
		const { product, source } = await seedChecked();
		const settled: number[] = [];
		const s = setup(async (id) => {
			settled.push(id);
		});
		await s.run(`/tamanhos ${product.id}`);
		const token = tokenOf(s.sent[0].buttons);
		await s.click(`chg:${token}:2`);
		await s.click(`chg:${token}:0`);
		await s.click(`chg:${token}:1`);
		expect(s.answers.map((a) => a.text)).toEqual(['44 marcado', '40 marcado', '42 desmarcado']);
		expect(s.edits.at(-1)?.buttons[0]).toEqual([
			{ text: '✓ 40 · esgotado', callbackData: `chg:${token}:0` },
			{ text: '42 · 5 un.', callbackData: `chg:${token}:1` },
		]);
		// Nada vale antes do Salvar.
		expect((await getSource(env.DB, source.id))?.sizeLabel).toBe('42');

		await s.click(`chg:${token}:done`);
		expect(s.texts.at(-1)).toEqual({
			messageId: 50,
			message: {
				html: `Pronto: agora o robô vigia os tamanhos 40, 44 de #${product.id} Calça de teste. A próxima checagem já usa a escolha nova.`,
			},
		});
		expect(settled).toEqual([source.id]);
		expect(await getSource(env.DB, source.id)).toMatchObject({ sizeLabel: '40|44', available: null, priceCents: null, nextCheckAt: NOW });
		expect(await getProduct(env.DB, product.id)).toMatchObject({ desiredSize: '40|44', targetPriceCents: 15000 });
		expect(await listRecentSnapshots(env.DB, source.id, 10)).toHaveLength(1);
		expect(await listActiveAlertTypes(env.DB, 'source', source.id)).toEqual(new Set());
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toBeNull();
	});

	it('espera a visita em andamento antes de trocar', async () => {
		const { product, source } = await seedChecked();
		// A visita termina e grava o estado do tamanho antigo; a troca vem depois e apaga.
		const s = setup(async (id) => {
			await saveCheckSuccess(env.DB, id, { state: STATE, nextCheckAt: NOW + 30 * MINUTE, sizeMissingSince: null }, NOW);
		});
		await s.run(`/tamanhos ${product.id}`);
		await s.run('44');
		expect(await getSource(env.DB, source.id)).toMatchObject({ sizeLabel: '44', available: null, nextCheckAt: NOW });
	});

	it('os tamanhos podem vir escritos, e o que não existe recebe a dica', async () => {
		const { product, source } = await seedChecked();
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		await s.run('99');
		expect(s.sent[1].html).toContain('Marque os tamanhos na mensagem com os botões');
		await s.run('44 e 42');
		expect((await getSource(env.DB, source.id))?.sizeLabel).toBe('42|44');
	});

	it('sem nenhum marcado, pede um; com os mesmos, não mexe na fonte', async () => {
		const { product, source } = await seedChecked();
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		const token = tokenOf(s.sent[0].buttons);
		await s.click(`chg:${token}:1`);
		await s.click(`chg:${token}:done`);
		expect(s.answers.at(-1)?.text).toBe('Marque pelo menos um tamanho.');
		await s.click(`chg:${token}:1`);
		await s.click(`chg:${token}:done`);
		expect(s.texts.at(-1)?.message.html).toBe('Nada mudou: esses tamanhos já estavam sendo vigiados.');
		expect(await getSource(env.DB, source.id)).toMatchObject({ sizeLabel: '42', available: true });
	});

	it('ficar com parte dos tamanhos de hoje também é uma troca', async () => {
		const { product, source } = await seedChecked();
		await changeSourceSize(env.DB, source, '42|44', NOW);
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		await s.run('42');
		expect((await getSource(env.DB, source.id))?.sizeLabel).toBe('42');
	});

	it('Cancelar, /cancelar e a troca vencida não mudam nada', async () => {
		const { product, source } = await seedChecked();
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		await s.click(`chg:${tokenOf(s.sent[0].buttons)}:cancel`);
		expect(s.texts.at(-1)?.message.html).toBe('Troca cancelada. Os tamanhos continuam os mesmos.');

		await s.run(`/tamanhos ${product.id}`);
		const old = tokenOf(s.sent[1].buttons);
		await s.run('/cancelar');
		await s.click(`chg:${old}:done`);
		expect(s.answers.at(-1)?.text).toBe('Essa troca já terminou. Para começar outra, /tamanhos.');

		await s.run(`/tamanhos ${product.id}`);
		s.ctx.now = NOW + PENDING_ACTION_TTL_MS;
		await s.run('44');
		expect(s.sent.at(-1)?.html).toBe('Não entendi. O /ajuda mostra os comandos.');
		expect((await getSource(env.DB, source.id))?.sizeLabel).toBe('42');
	});

	it('botão de outra troca não mexe na atual', async () => {
		const { product, source } = await seedChecked();
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		await s.run(`/tamanhos ${product.id}`);
		await s.click(`chg:${tokenOf(s.sent[0].buttons)}:cancel`);
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toMatchObject({ kind: 'change_sizes', sourceId: source.id });
	});

	it('tamanho vigiado que saiu da página aparece marcado, e só sai se for desmarcado', async () => {
		const { product, source } = await seedChecked();
		await changeSourceSize(env.DB, source, '42|46', NOW);
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		expect(s.sent[0].buttons?.[1][1]).toMatchObject({ text: '✓ 46 · fora da página' });
		const token = tokenOf(s.sent[0].buttons);
		await s.click(`chg:${token}:2`);
		await s.click(`chg:${token}:done`);
		expect((await getSource(env.DB, source.id))?.sizeLabel).toBe('42|44|46');
	});

	it('peça ainda sem leitura e peça de um tamanho só explicam por que não dá', async () => {
		const { product, source } = await seed(env.DB);
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		expect(s.sent[0].html).toContain('Ainda não li os tamanhos');
		await insertSnapshot(env.DB, { sourceId: source.id, checkedAt: NOW, ...STATE, sizes: [SIZES[1]] });
		await s.run(`/tamanhos ${product.id}`);
		expect(s.sent[1].html).toContain('só tem um tamanho na página');
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toBeNull();
	});

	it('peça pausada: troca, e lembra que está pausada', async () => {
		const { product } = await seedChecked();
		await setProductActive(env.DB, product.id, false, NOW);
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		await s.run('44');
		expect(s.sent.at(-1)?.html).toBe(
			`Pronto: agora o robô vigia o tamanho 44 de #${product.id} Calça de teste. A peça está pausada; para voltar, /retomar ${product.id}.`,
		);
	});

	it('peça em mais de uma loja: pergunta em qual, e o toque abre os tamanhos dela', async () => {
		const { product, store, source } = await seedChecked();
		const url = 'https://www.loja-exemplo.com.br/outra';
		const other = await createSource(env.DB, { productId: product.id, storeId: store.id, url, sizeLabel: 'G|GG' }, NOW);
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		expect(s.sent[0].buttons).toEqual([
			[{ text: 'Loja Exemplo: tamanho 42', callbackData: `sizes:${source.id}` }],
			[{ text: 'Loja Exemplo: tamanhos G, GG', callbackData: `sizes:${other.id}` }],
		]);
		await s.click(`sizes:${source.id}`);
		expect(s.edits).toEqual([{ messageId: 50, buttons: [] }]);
		expect(s.sent[1].html).toContain('hoje: tamanho 42');
	});

	it('peça removida no meio da troca', async () => {
		const { product, source } = await seedChecked();
		const s = setup();
		await s.run(`/tamanhos ${product.id}`);
		await env.DB.prepare('DELETE FROM products').run();
		await s.run('44');
		expect(s.sent.at(-1)?.html).toBe('Esse produto não existe mais.');
		await s.click(`sizes:${source.id}`);
		expect(s.sent.at(-1)?.html).toBe('Esse produto não existe mais.');
	});

	it('depois da troca, o histórico mostra o tamanho novo nas leituras antigas', async () => {
		const { product, source } = await seedChecked();
		await changeSourceSize(env.DB, source, '44', NOW);
		const s = setup();
		await s.run(`/historico ${product.id}`);
		expect(s.sent[0].html).toContain('30/11 às 08:30 · 1 unidade · cartão R$ 200,00');
	});
});
