/**
 * Módulo da plataforma Nuvemshop (Tiendanube). Tudo está no HTML do servidor:
 *
 * - página de produto: `<meta property="og:type" content="nuvemshop:product">`,
 *   que vem da plataforma e não do tema. Serve também para reconhecer a
 *   plataforma no /add;
 * - variantes: atributo `data-variants` (JSON com as entidades HTML). Cada
 *   variante é uma combinação de opções (`option0` a `option2`) e traz preço em
 *   centavos (`price_number_raw`), preço "De" (`compare_at_price_number_raw`),
 *   Pix (`price_with_payment_discount_short`), `available` e `stock`
 *   (`null` quando a loja não controla o estoque daquela variante). Com a variante
 *   à venda, zero ou menos quer dizer que a loja vende sem estoque, e a quantidade
 *   vira desconhecida;
 * - nome de cada opção: `<label for="variation_N">`, com N = índice + 1;
 * - título: `og:title`; foto: `og:image`.
 *
 * Alguns temas mostram vitrines de outros produtos, cada uma com o seu
 * `data-variants` e os seus rótulos, antes do produto da página. Por isso as
 * variantes e os rótulos são lidos só no bloco do produto (`js-product-detail`).
 *
 * Algumas lojas cobram diferente por tamanho. Nesse caso cada tamanho leva os
 * próprios preços, e os do produto ficam com o mais barato.
 *
 * Peça sem opção nenhuma (um pingente) vem com uma variante só, sem
 * `option0`, e vira tamanho único.
 *
 * Dá ParseError de propósito produto com mais de um valor numa opção que não é
 * o tamanho (várias cores, "com e sem desgaste"): o estoque de um tamanho
 * dependeria de qual cor a pessoa quer.
 */
import { decodeEntities, metaContent, ogImageUrl } from '../lib/html';
import { parseBrl } from '../lib/money';
import { ONE_SIZE_LABEL, isSizeOption } from '../lib/size-label';
import { pathProductKey } from '../lib/url';
import { asRecord, invalid } from './fields';
import { ParseError, type ProductSnapshot, type SizeState, type StoreAdapter } from './types';

interface Variant {
	id: number;
	options: string[];
	available: boolean;
	stock: number | null;
	priceCents: number;
	listPriceCents?: number;
	pixPriceCents?: number;
}

const PRODUCT_TYPE = 'nuvemshop:product';
const VARIANTS_ATTR = 'data-variants="';

function toVariant(raw: unknown, i: number): Variant {
	const v = asRecord(raw, `[${i}]`);
	const int = (key: string): number => {
		if (!Number.isInteger(v[key])) invalid(`[${i}].${key}`, 'inteiro');
		return v[key] as number;
	};
	if (typeof v.available !== 'boolean') invalid(`[${i}].available`, 'booleano');
	if (v.stock !== null && !Number.isInteger(v.stock)) invalid(`[${i}].stock`, 'inteiro ou null');

	const priceCents = int('price_number_raw');
	if (priceCents <= 0) invalid(`[${i}].price_number_raw`, 'preço positivo');
	const variant: Variant = {
		id: int('id'),
		options: [v.option0, v.option1, v.option2].filter((o): o is string => typeof o === 'string' && o !== ''),
		available: v.available,
		stock: v.available && (v.stock as number) <= 0 ? null : (v.stock as number | null),
		priceCents,
	};
	if (Number.isInteger(v.compare_at_price_number_raw) && (v.compare_at_price_number_raw as number) > priceCents) {
		variant.listPriceCents = v.compare_at_price_number_raw as number;
	}
	if (typeof v.price_with_payment_discount_short === 'string' && v.price_with_payment_discount_short !== '') {
		const pix = parseBrl(v.price_with_payment_discount_short);
		if (pix > 0 && pix < priceCents) variant.pixPriceCents = pix;
	}
	return variant;
}

/**
 * Trecho do HTML com o produto da página: do bloco `js-product-detail` até o
 * próximo `js-product-container` (a primeira vitrine depois dele). Sem esse
 * bloco, a página inteira.
 */
function productScope(html: string): string {
	const detail = /class="[^"]*\bjs-product-detail\b[^"]*"/.exec(html);
	if (!detail) return html;
	const next = html.indexOf('js-product-container', detail.index + detail[0].length);
	return html.slice(detail.index, next < 0 ? html.length : next);
}

function readVariants(html: string): Variant[] {
	const start = html.indexOf(VARIANTS_ATTR);
	if (start < 0) throw new ParseError('variantes', 'atributo data-variants não encontrado');
	const from = start + VARIANTS_ATTR.length;
	const end = html.indexOf('"', from);
	if (end < 0) throw new ParseError('variantes', 'data-variants sem fechamento');
	let raw: unknown;
	try {
		raw = JSON.parse(decodeEntities(html.slice(from, end)));
	} catch (e) {
		throw new ParseError('variantes', `JSON inválido (${(e as Error).message})`);
	}
	try {
		if (!Array.isArray(raw) || raw.length === 0) invalid('data-variants', 'lista com pelo menos uma variante');
		return raw.map(toVariant);
	} catch (e) {
		throw new ParseError('variantes', `formato inesperado (${(e as Error).message})`);
	}
}

/** Nome de cada opção, na ordem de `option0`, `option1`... */
function readOptionNames(html: string): string[] {
	const names: string[] = [];
	for (const m of html.matchAll(/<label\b[^>]*\bfor="variation_(\d+)"[^>]*>([^<]*)/g)) {
		const index = Number(m[1]) - 1;
		if (index >= 0 && names[index] === undefined) names[index] = decodeEntities(m[2]).trim();
	}
	return names;
}

function buildSizes(variants: Variant[], optionNames: string[]): SizeState[] {
	const sizeIndex = optionNames.findIndex((name) => name !== undefined && isSizeOption(name));
	if (variants.length === 1 && (sizeIndex < 0 || variants[0].options.length === 0)) {
		const [{ id, available, stock }] = variants;
		return [{ label: ONE_SIZE_LABEL, available, variantId: String(id), ...(stock !== null && { stock }) }];
	}
	if (sizeIndex < 0) throw new ParseError('tamanhos', 'opção de tamanho não encontrada');

	for (let i = 0; i < optionNames.length; i++) {
		if (i === sizeIndex) continue;
		const values = new Set(variants.map((v) => v.options[i]));
		if (values.size > 1) {
			const name = optionNames[i] ?? `opção ${i + 1}`;
			throw new ParseError(
				name.toLowerCase(),
				`produto com ${values.size} opções de ${name}; o módulo ainda não separa o estoque por elas`,
			);
		}
	}

	const pricesVary = new Set(variants.map((v) => `${v.priceCents}/${v.listPriceCents}/${v.pixPriceCents}`)).size > 1;
	return variants.map((v) => {
		const label = v.options[sizeIndex];
		if (label === undefined) throw new ParseError('tamanhos', `variante ${v.id} sem tamanho`);
		const size: SizeState = { label, available: v.available, variantId: String(v.id) };
		if (v.stock !== null) size.stock = v.stock;
		if (pricesVary) {
			size.priceCents = v.priceCents;
			if (v.listPriceCents !== undefined) size.listPriceCents = v.listPriceCents;
			if (v.pixPriceCents !== undefined) size.pixPriceCents = v.pixPriceCents;
		}
		return size;
	});
}

export function parseNuvemshop(html: string): ProductSnapshot {
	const title = metaContent(html, 'og:title');
	if (!title) throw new ParseError('título', 'og:title não encontrado');
	const product = productScope(html);
	const variants = readVariants(product);
	const sizes = buildSizes(variants, readOptionNames(product));

	// Preços do produto: os da variante mais barata, entre as que dá para comprar quando houver.
	const pool = variants.some((v) => v.available) ? variants.filter((v) => v.available) : variants;
	const cheapest = pool.reduce((a, b) => (b.priceCents < a.priceCents ? b : a));
	const snapshot: ProductSnapshot = { title, priceCents: cheapest.priceCents, sizes };
	if (cheapest.pixPriceCents !== undefined) snapshot.pixPriceCents = cheapest.pixPriceCents;
	if (cheapest.listPriceCents !== undefined) snapshot.listPriceCents = cheapest.listPriceCents;
	// A og:image da Nuvemshop vem em http; a versão https fica na secure_url.
	const imageUrl = ogImageUrl(html, 'og:image:secure_url') ?? ogImageUrl(html);
	if (imageUrl) snapshot.imageUrl = imageUrl;
	return snapshot;
}

/** A página só cita a `.webp`, mas a CDN guarda a foto original no mesmo endereço, em um destes formatos. */
function originalPhotos(imageUrl: string): string[] {
	const base = /^(.*)\.webp$/i.exec(imageUrl)?.[1];
	return base === undefined ? [] : [`${base}.jpg`, `${base}.png`];
}

const isNuvemshopProduct = (html: string): boolean => metaContent(html, 'og:type') === PRODUCT_TYPE;

export const nuvemshop: StoreAdapter = {
	id: 'nuvemshop',
	isProductPage: (html) => isNuvemshopProduct(html) && html.includes(VARIANTS_ATTR),
	detect: isNuvemshopProduct,
	// Só o `/produtos/<peça>` conta: a mesma peça pode abrir por mais de um caminho.
	productKey: (productUrl) => /\/produtos\/([^/]+)/i.exec(new URL(productUrl).pathname)?.[1].toLowerCase() ?? pathProductKey(productUrl),
	parse: parseNuvemshop,
	photoAlternatives: originalPhotos,
};
