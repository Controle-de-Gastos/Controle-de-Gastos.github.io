// DOM mínimo para renderizar componentes Preact no Node (sem jsdom): elementos, texto, atributos, estilo e eventos.
class Node {
  childNodes: Node[] = [];
  parentNode: Node | null = null;
  constructor(public nodeType: number, public ownerDocument: Doc | null) {}
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling(): Node | null {
    const p = this.parentNode;
    if (!p) return null;
    return p.childNodes[p.childNodes.indexOf(this) + 1] ?? null;
  }
  insertBefore(n: Node, ref: Node | null) {
    if (n.parentNode) n.parentNode.removeChild(n);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n);
    n.parentNode = this;
    return n;
  }
  appendChild(n: Node) { return this.insertBefore(n, null); }
  removeChild(n: Node) {
    const i = this.childNodes.indexOf(n);
    if (i >= 0) this.childNodes.splice(i, 1);
    n.parentNode = null;
    return n;
  }
  remove() { this.parentNode?.removeChild(this); }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join(''); }
}

class Text extends Node {
  constructor(public data: string, doc: Doc) { super(3, doc); }
  get textContent() { return this.data; }
}

class Element extends Node {
  attributes: Record<string, string> = {};
  style: Record<string, string> & { cssText?: string; setProperty(k: string, v: string): void } =
    Object.assign(Object.create(null), { setProperty(this: Record<string, string>, k: string, v: string) { this[k] = v; } });
  private listeners: Record<string, ((e: unknown) => void)[]> = {};
  constructor(public localName: string, public namespaceURI: string | null, doc: Doc) { super(1, doc); }
  get nodeName() { return this.localName.toUpperCase(); }
  setAttribute(k: string, v: unknown) { this.attributes[k] = String(v); }
  getAttribute(k: string) { return k in this.attributes ? this.attributes[k] : null; }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener(t: string, fn: (e: unknown) => void) { (this.listeners[t] ??= []).push(fn); }
  removeEventListener(t: string, fn: (e: unknown) => void) { this.listeners[t] = (this.listeners[t] ?? []).filter((f) => f !== fn); }
  dispatch(type: string) { for (const fn of this.listeners[type] ?? []) fn.call(this, { type, target: this }); }
  querySelector(sel: string): Element | null {
    for (const c of this.childNodes) {
      if (!(c instanceof Element)) continue;
      if (c.localName === sel) return c;
      const inner = c.querySelector(sel);
      if (inner) return inner;
    }
    return null;
  }
}

class Doc {
  createElementNS(ns: string | null, name: string) { return new Element(name, ns, this); }
  createElement(name: string) { return new Element(name, 'http://www.w3.org/1999/xhtml', this); }
  createTextNode(s: string) { return new Text(String(s), this); }
}

/** Um contêiner para `render`, como um <div> de uma página. */
export function container(): Element {
  const doc = new Doc();
  (globalThis as { document?: unknown }).document ??= doc;
  return doc.createElement('div');
}
export type { Element as MiniElement };
