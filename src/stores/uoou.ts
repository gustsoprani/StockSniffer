/**
 * Módulo da plataforma Uoou Solutions. Caso A: tudo está
 * no HTML do servidor. Onde fica cada dado (seção 9 do PROJETO.md):
 *
 * - título e preço por variante: `window.productInfo` (preço já em centavos).
 *   É também o que identifica a página de produto: vem da plataforma, e o
 *   JSON-LD de produto depende do tema (falta em algumas lojas);
 * - tamanho de cada variante: objeto `options` do seletor `#option-selector`
 *   (tamanho esgotado vem com `variants: []`);
 * - estoque por variante: `#product-variants > div[data-variant-stock]`.
 *   Variante sob encomenda (`data-variant-ondemand="1"`) vem com estoque 0,
 *   mas dá para comprar;
 * - Pix e preço "De": dentro de `div[slot="<variante>"]`. Produto todo
 *   esgotado não tem slots, e aí Pix e "De" ficam sem valor;
 * - foto principal: `<meta property="og:image">`. É opcional: sem ela, o
 *   alerta sai só com o texto.
 *
 * A página também traz cards de outros produtos com o próprio "De:" e Pix,
 * então esses dois valores só são lidos dentro dos slots do produto.
 *
 * Dão ParseError de propósito: loja que só mostra o preço com login
 * (`.price-no-show`, comum no atacado) e produto com mais de uma cor na mesma
 * página, porque cada tamanho lista as variantes de todas as cores e o
 * estoque de uma cor passaria pelo de outra.
 */
import { UOOU_SOLD_OUT_INTERVAL_MS } from '../config';
import { ogImageUrl, readBalancedDiv, readBalancedJson } from '../lib/html';
import { parseBrl } from '../lib/money';
import { pathProductKey } from '../lib/url';
import { ParseError, type ProductSnapshot, type SizeState, type StoreAdapter } from './types';

interface ProductInfo {
	name: string;
	variants: Array<{ id: number; isMaster: boolean; price: number }>;
}

interface SizeOption {
	value: string;
	variants: number[];
}

interface OptionGroup {
	name: string;
	type: string;
	options: SizeOption[];
}

// Validação à mão, sem Zod: a primeira validação do Zod em cada isolate custava
// ~1,7 ms dos 10 ms de CPU, e o Zod sozinho ocupava quase todo o pacote do Worker.

function invalid(path: string, expected: string): never {
	throw new Error(`${path}: esperava ${expected}`);
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(path, 'objeto');
	return value as Record<string, unknown>;
}

function asArray(value: unknown, path: string): unknown[] {
	if (!Array.isArray(value)) invalid(path, 'array');
	return value;
}

function asString(value: unknown, path: string): string {
	if (typeof value !== 'string') invalid(path, 'texto');
	return value;
}

function asInt(value: unknown, path: string): number {
	if (!Number.isInteger(value)) invalid(path, 'inteiro');
	return value as number;
}

function toProductInfo(raw: unknown): ProductInfo {
	const info = asRecord(raw, 'productInfo');
	const name = asString(info.name, 'name');
	if (name.trim() === '') invalid('name', 'texto não vazio');
	const variants = asArray(info.variants, 'variants').map((item, i) => {
		const v = asRecord(item, `variants[${i}]`);
		if (typeof v.isMaster !== 'boolean') invalid(`variants[${i}].isMaster`, 'booleano');
		const price = asInt(v.price, `variants[${i}].price`);
		if (price <= 0) invalid(`variants[${i}].price`, 'preço positivo');
		return { id: asInt(v.id, `variants[${i}].id`), isMaster: v.isMaster, price };
	});
	if (variants.length === 0) invalid('variants', 'pelo menos uma variante');
	return { name, variants };
}

function toOptionGroups(raw: unknown): OptionGroup[] {
	return asArray(raw, 'options').map((item, i) => {
		const g = asRecord(item, `options[${i}]`);
		return {
			name: asString(g.name, `options[${i}].name`),
			type: asString(g.type, `options[${i}].type`),
			options: asArray(g.options, `options[${i}].options`).map((opt, j) => {
				const o = asRecord(opt, `options[${i}].options[${j}]`);
				return {
					value: asString(o.value, `options[${i}].options[${j}].value`),
					variants: asArray(o.variants, `options[${i}].options[${j}].variants`).map((id, k) =>
						asInt(id, `options[${i}].options[${j}].variants[${k}]`),
					),
				};
			}),
		};
	});
}

/** Acha o JSON depois de `marker` e valida; qualquer falha vira ParseError do campo. */
function readJsonAfter<T>(html: string, marker: RegExp, validate: (raw: unknown) => T, field: string): T {
	const m = marker.exec(html);
	if (!m) throw new ParseError(field, 'bloco não encontrado');
	const start = m.index + m[0].length - 1; // o marcador termina no { ou [
	let raw: unknown;
	try {
		raw = JSON.parse(readBalancedJson(html, start));
	} catch (e) {
		throw new ParseError(field, `JSON inválido (${(e as Error).message})`);
	}
	try {
		return validate(raw);
	} catch (e) {
		throw new ParseError(field, `formato inesperado (${(e as Error).message})`);
	}
}

const PRODUCT_INFO = /window\.productInfo\s*=\s*\{/;

function readProductInfo(html: string): ProductInfo {
	return readJsonAfter(html, PRODUCT_INFO, toProductInfo, 'productInfo');
}

function readSizeOptions(html: string): SizeOption[] {
	const groups = readJsonAfter(html, /el\s*:\s*['"]#option-selector['"][\s\S]{0,2000}?options\s*:\s*\[/, toOptionGroups, 'opções');
	const colors = groups.find((g) => g.type === 'color') ?? groups.find((g) => g.name === 'Cor');
	if (colors && colors.options.length > 1) {
		throw new ParseError('cores', `produto com ${colors.options.length} cores; o módulo ainda não separa o estoque por cor`);
	}
	const size = groups.find((g) => g.type === 'size') ?? groups.find((g) => g.name === 'Tamanho');
	if (!size || size.options.length === 0) throw new ParseError('tamanhos', 'grupo de tamanhos não encontrado');
	return size.options;
}

interface VariantStock {
	stock: number;
	onDemand: boolean;
}

/** Estoque de cada variante, lido de #product-variants. */
function readStocks(html: string): Map<number, VariantStock> {
	const block = /<div\b[^>]*\bid="product-variants"[^>]*>/.exec(html);
	if (!block) throw new ParseError('estoque', 'bloco #product-variants não encontrado');
	const stocks = new Map<number, VariantStock>();
	for (const tag of readBalancedDiv(html, block.index).matchAll(/<div\b[^>]*\bdata-variant-id="(\d+)"[^>]*>/g)) {
		const stock = /\bdata-variant-stock="(\d*)"/.exec(tag[0]);
		if (!stock) throw new ParseError('estoque', `variante ${tag[1]} sem data-variant-stock`);
		stocks.set(Number(tag[1]), {
			stock: stock[1] === '' ? 0 : Number(stock[1]),
			onDemand: /\bdata-variant-ondemand="1"/.test(tag[0]),
		});
	}
	if (stocks.size === 0) throw new ParseError('estoque', '#product-variants vazio');
	return stocks;
}

function buildSizes(options: SizeOption[], stocks: Map<number, VariantStock>): SizeState[] {
	return options.map((option) => {
		let stock = 0;
		let onDemand = false;
		for (const id of option.variants) {
			const s = stocks.get(id);
			if (s === undefined) throw new ParseError('estoque', `variante ${id} do tamanho ${option.value} sem estoque`);
			stock += s.stock;
			onDemand ||= s.onDemand;
		}
		const label = option.value.trim();
		// Sob encomenda, a quantidade não limita a compra, então fica sem estoque conhecido.
		const size: SizeState = onDemand ? { label, available: true } : { label, available: stock > 0, stock };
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
	if (/class="price-no-show"/.test(html)) throw new ParseError('preço', 'a loja só mostra o preço para quem faz login');
	const info = readProductInfo(html);
	const sizes = buildSizes(readSizeOptions(html), readStocks(html));

	const master = info.variants.find((v) => v.isMaster) ?? info.variants[0];
	const snapshot: ProductSnapshot = { title: info.name.trim(), priceCents: master.price, sizes };
	const imageUrl = ogImageUrl(html);
	if (imageUrl) snapshot.imageUrl = imageUrl;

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
	// Sem domínio fixo: o /add reconhece a loja pela página (`detect`), e a loja fica gravada com o módulo.
	domains: [],
	isProductPage: (html) => PRODUCT_INFO.test(html),
	// O `window.productInfo` sozinho é um nome genérico; as imagens no CDN da Uoou confirmam a plataforma.
	detect: (html) => PRODUCT_INFO.test(html) && html.includes('uooucdn.com.br'),
	productKey: pathProductKey,
	parse: parseUoou,
	soldOutIntervalMs: UOOU_SOLD_OUT_INTERVAL_MS,
};
