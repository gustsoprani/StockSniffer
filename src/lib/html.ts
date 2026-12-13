/**
 * Utilitários para ler pedaços de HTML sem montar a árvore inteira.
 * As páginas têm ~600 KB e o Worker tem 10 ms de CPU, então os módulos
 * procuram só os blocos que interessam, por índice e expressão regular.
 */
import { normalizeDomain } from './domain';
import { comparableUrl } from './url';

/**
 * Devolve o JSON (objeto ou array) que começa em `start`, até o fechamento
 * correspondente. Ignora chaves e colchetes dentro de strings.
 */
export function readBalancedJson(src: string, start: number): string {
	const open = src[start];
	if (open !== '{' && open !== '[') throw new Error(`esperava { ou [ na posição ${start}`);
	const close = open === '{' ? '}' : ']';
	let depth = 0;
	let inString = false;
	for (let i = start; i < src.length; i++) {
		const c = src[i];
		if (inString) {
			if (c === '\\') i++;
			else if (c === '"') inString = false;
			continue;
		}
		if (c === '"') inString = true;
		else if (c === open) depth++;
		else if (c === close && --depth === 0) return src.slice(start, i + 1);
	}
	throw new Error(`JSON sem fechamento a partir da posição ${start}`);
}

/** Devolve o elemento <div> que abre em `start`, com o conteúdo, até o </div> correspondente. */
export function readBalancedDiv(src: string, start: number): string {
	const tags = /<div\b|<\/div>/g;
	tags.lastIndex = start;
	let depth = 0;
	let m: RegExpExecArray | null;
	while ((m = tags.exec(src))) {
		depth += m[0] === '</div>' ? -1 : 1;
		if (depth === 0) return src.slice(start, m.index + m[0].length);
	}
	throw new Error(`<div> sem fechamento a partir da posição ${start}`);
}

/**
 * Quantos links distintos da página levam ao domínio da loja (ou a um
 * subdomínio dele). Links que só mudam a query contam uma vez; âncoras,
 * `javascript:`, `mailto:` e `tel:` ficam de fora.
 */
export function countInternalLinks(html: string, pageUrl: string, domain: string): number {
	const links = new Set<string>();
	for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"']*)["']/gi)) {
		const href = m[1].trim();
		if (href === '' || /^(?:#|javascript:|mailto:|tel:)/i.test(href)) continue;
		let url: URL;
		try {
			url = new URL(href, pageUrl);
		} catch {
			continue;
		}
		const host = normalizeDomain(url.hostname);
		if (host === domain || host.endsWith(`.${domain}`)) links.add(comparableUrl(url.href));
	}
	return links.size;
}

const MAX_TITLE_LENGTH = 200;

/** Texto do primeiro <title>, sem espaços sobrando e com as entidades HTML decodificadas; null se não houver. */
export function pageTitle(html: string): string | null {
	const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
	if (!m) return null;
	const text = decodeEntities(m[1]).replace(/\s+/g, ' ').trim();
	return text === '' ? null : text.slice(0, MAX_TITLE_LENGTH);
}

/**
 * O `content` da primeira <meta> com este `property` ou `name` (como "og:image"),
 * com as entidades HTML decodificadas; null se não houver ou se estiver vazio.
 */
export function metaContent(html: string, key: string): string | null {
	const wanted = key.toLowerCase();
	for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
		const name = /\s(?:property|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag[0]);
		if ((name?.[1] ?? name?.[2])?.toLowerCase() !== wanted) continue;
		const content = /\scontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag[0]);
		const value = decodeEntities(content?.[1] ?? content?.[2] ?? '').trim();
		return value === '' ? null : value;
	}
	return null;
}

/** A foto principal da página, pela tag `og:image` (ou outra, como `og:image:secure_url`), quando é um link http(s) completo. */
export function ogImageUrl(html: string, key = 'og:image'): string | null {
	const value = metaContent(html, key);
	if (!value) return null;
	try {
		const url = new URL(value);
		return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
	} catch {
		return null;
	}
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
		if (code[0] !== '#') return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
		const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
		return n <= 0x10ffff ? String.fromCodePoint(n) : whole;
	});
}

/** Todos os blocos <script type="application/ld+json"> que são JSON válido. */
export function jsonLdBlocks(html: string): unknown[] {
	const blocks: unknown[] = [];
	for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
		try {
			blocks.push(JSON.parse(m[1]));
		} catch {
			// Bloco quebrado não impede de olhar os outros.
		}
	}
	return blocks;
}

/** O primeiro objeto JSON-LD com @type "Product", inclusive dentro de arrays e @graph. */
export function findJsonLdProduct(html: string): Record<string, unknown> | null {
	const pending = jsonLdBlocks(html);
	while (pending.length) {
		const item = pending.shift();
		if (Array.isArray(item)) {
			pending.push(...item);
		} else if (item && typeof item === 'object') {
			const obj = item as Record<string, unknown>;
			const type = obj['@type'];
			if (type === 'Product' || (Array.isArray(type) && type.includes('Product'))) return obj;
			if (Array.isArray(obj['@graph'])) pending.push(...obj['@graph']);
		}
	}
	return null;
}
