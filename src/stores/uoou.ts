/**
 * Módulo da plataforma Uoou Solutions (ex.: Loja Uoou). Caso A: tudo está
 * no HTML do servidor. Onde fica cada dado (seção 9 do PROJETO.md):
 *
 * - título e preço por variante: `window.productInfo` (preço já em centavos);
 * - tamanho de cada variante: objeto `options` do seletor `#option-selector`
 *   (tamanho esgotado vem com `variants: []`);
 * - estoque por variante: `#product-variants > div[data-variant-stock]`;
 * - Pix e preço "De": dentro de `div[slot="<variante>"]`. Produto todo
 *   esgotado não tem slots, e aí Pix e "De" ficam sem valor.
 *
 * A página também traz cards de outros produtos com o próprio "De:" e Pix,
 * então esses dois valores só são lidos dentro dos slots do produto.
 */
import { z } from 'zod';
import { findJsonLdProduct, readBalancedDiv, readBalancedJson } from '../lib/html';
import { parseBrl } from '../lib/money';
import { ParseError, type ProductSnapshot, type SizeState, type StoreAdapter } from './types';

const productInfoSchema = z.object({
	name: z.string().min(1),
	variants: z
		.array(
			z.object({
				id: z.number().int(),
				isMaster: z.boolean(),
				price: z.number().int().positive(),
			}),
		)
		.min(1),
});

const optionGroupsSchema = z.array(
	z.object({
		name: z.string(),
		type: z.string(),
		options: z.array(
			z.object({
				value: z.string(),
				variants: z.array(z.number().int()),
			}),
		),
	}),
);

type ProductInfo = z.infer<typeof productInfoSchema>;

/** Acha o JSON depois de `marker` e valida; qualquer falha vira ParseError do campo. */
function readJsonAfter<T>(html: string, marker: RegExp, schema: z.ZodType<T>, field: string): T {
	const m = marker.exec(html);
	if (!m) throw new ParseError(field, 'bloco não encontrado');
	const start = m.index + m[0].length - 1; // o marcador termina no { ou [
	let raw: unknown;
	try {
		raw = JSON.parse(readBalancedJson(html, start));
	} catch (e) {
		throw new ParseError(field, `JSON inválido (${(e as Error).message})`);
	}
	const parsed = schema.safeParse(raw);
	if (!parsed.success) throw new ParseError(field, `formato inesperado (${parsed.error.issues[0]?.message})`);
	return parsed.data;
}

function readProductInfo(html: string): ProductInfo {
	return readJsonAfter(html, /window\.productInfo\s*=\s*\{/, productInfoSchema, 'productInfo');
}

function readSizeOptions(html: string): Array<{ value: string; variants: number[] }> {
	const groups = readJsonAfter(
		html,
		/el\s*:\s*['"]#option-selector['"][\s\S]{0,2000}?options\s*:\s*\[/,
		optionGroupsSchema,
		'opções',
	);
	const size = groups.find((g) => g.type === 'size') ?? groups.find((g) => g.name === 'Tamanho');
	if (!size || size.options.length === 0) throw new ParseError('tamanhos', 'grupo de tamanhos não encontrado');
	return size.options;
}

/** Estoque de cada variante, lido de #product-variants. */
function readStocks(html: string): Map<number, number> {
	const block = /<div\b[^>]*\bid="product-variants"[^>]*>/.exec(html);
	if (!block) throw new ParseError('estoque', 'bloco #product-variants não encontrado');
	const stocks = new Map<number, number>();
	for (const tag of readBalancedDiv(html, block.index).matchAll(/<div\b[^>]*\bdata-variant-id="(\d+)"[^>]*>/g)) {
		const stock = /\bdata-variant-stock="(\d*)"/.exec(tag[0]);
		if (!stock) throw new ParseError('estoque', `variante ${tag[1]} sem data-variant-stock`);
		stocks.set(Number(tag[1]), stock[1] === '' ? 0 : Number(stock[1]));
	}
	if (stocks.size === 0) throw new ParseError('estoque', '#product-variants vazio');
	return stocks;
}

function buildSizes(options: Array<{ value: string; variants: number[] }>, stocks: Map<number, number>): SizeState[] {
	return options.map((option) => {
		let stock = 0;
		for (const id of option.variants) {
			const s = stocks.get(id);
			if (s === undefined) throw new ParseError('estoque', `variante ${id} do tamanho ${option.value} sem estoque`);
			stock += s;
		}
		const size: SizeState = { label: option.value.trim(), available: stock > 0, stock };
		if (option.variants.length === 1) size.variantId = String(option.variants[0]);
		return size;
	});
}

/** Conteúdo de todos os div[slot] de uma variante (há um de preço e um de pagamento). */
function slotContents(html: string): Map<number, string> {
	const slots = new Map<number, string>();
	for (const m of html.matchAll(/<div slot="(\d+)" data-priceable-type="variant">/g)) {
		const id = Number(m[1]);
		slots.set(id, (slots.get(id) ?? '') + readBalancedDiv(html, m.index));
	}
	return slots;
}

function readSlotPrices(slot: string): { pixPriceCents?: number; listPriceCents?: number } {
	const prices: { pixPriceCents?: number; listPriceCents?: number } = {};

	if (/class="payment-method-name">\s*Pix\s*</.test(slot)) {
		const pix =
			/class="payment-method-name">\s*Pix\s*<\/span>\s*<span class="payment-method-price">\s*<span class="payment-method-value">([^<]+)</.exec(
				slot,
			);
		if (!pix) throw new ParseError('pix', 'forma de pagamento Pix sem valor');
		prices.pixPriceCents = parseBrl(pix[1]);
	}

	if (/class="box-price-of"/.test(slot)) {
		const from = /class="box-price-of"[^>]*>[\s\S]*?class="from-price[^"]*">([^<]+)</.exec(slot);
		if (!from) throw new ParseError('preço "De"', 'box-price-of sem valor');
		prices.listPriceCents = parseBrl(from[1]);
	}

	return prices;
}

export function parseUoou(html: string): ProductSnapshot {
	const info = readProductInfo(html);
	const sizes = buildSizes(readSizeOptions(html), readStocks(html));

	const master = info.variants.find((v) => v.isMaster) ?? info.variants[0];
	const snapshot: ProductSnapshot = { title: info.name.trim(), priceCents: master.price, sizes };

	// Prefere o slot de uma variante com estoque: o Pix informado é o de algo que dá para comprar.
	const slots = slotContents(html);
	const inStock = sizes.filter((s) => s.available && s.variantId).map((s) => Number(s.variantId));
	const candidates = [...inStock, ...info.variants.filter((v) => !v.isMaster).map((v) => v.id)];
	const slot = candidates.map((id) => slots.get(id)).find((content) => content && content.length > 0);

	if (slot) {
		try {
			Object.assign(snapshot, readSlotPrices(slot));
		} catch (e) {
			if (e instanceof ParseError) throw e;
			throw new ParseError('preço no slot', (e as Error).message);
		}
	} else if (sizes.some((s) => s.available)) {
		throw new ParseError('slots de preço', 'produto com estoque sem div[slot] de preço');
	}

	return snapshot;
}

export const uoou: StoreAdapter = {
	id: 'uoou',
	domains: ['loja-uoou.com.br'],
	isProductPage: (html) => findJsonLdProduct(html) !== null,
	parse: parseUoou,
};
