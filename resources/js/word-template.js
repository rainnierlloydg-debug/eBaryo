import { renderAsync } from 'docx-preview';
import JSZip from 'jszip';

// Serialize the paginated Word rendering, including its styles and embedded assets.
// The result is shared by the editor, resident preview and printed document.
export async function renderWordTemplate(file, { allowHyperlinks = false } = {}) {
    if (file.size > 10 * 1024 * 1024) throw new Error('Word templates must be 10 MB or smaller.');
    const bytes = await file.arrayBuffer();
    const archive = await JSZip.loadAsync(bytes);
    const entries = Object.values(archive.files);
    if (entries.length > 2000 || entries.reduce((sum, entry) => sum + (entry._data?.uncompressedSize || 0), 0) > 50 * 1024 * 1024) {
        throw new Error('Template is too large to process.');
    }
    for (const entry of entries.filter(entry => entry.name.endsWith('.rels'))) {
        const relationships = new DOMParser().parseFromString(await entry.async('string'), 'application/xml');
        if ([...relationships.getElementsByTagName('Relationship')].some(node => node.getAttribute('TargetMode')?.toLowerCase() === 'external'
            && !(allowHyperlinks && node.getAttribute('Type')?.endsWith('/hyperlink')))) {
            throw new Error('Embed images in the Word file instead of linking external content.');
        }
    }
    const xmlText = await archive.file('word/document.xml')?.async('string');
    if (!xmlText) throw new Error('Upload a valid Word .docx template.');
    const xml = new DOMParser().parseFromString(xmlText, 'application/xml');
    const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const sections = [...xml.getElementsByTagNameNS(namespace, 'sectPr')];
    const host = document.createElement('div');
    // Tab positions need layout measurements; keep the renderer out of view.
    host.style.cssText = 'position:fixed;left:-20000px;top:0;width:1000px;visibility:hidden;pointer-events:none';
    const styles = document.createElement('div');
    const pages = document.createElement('div');
    host.append(styles, pages);
    document.body.append(host);
    try {
        await renderAsync(bytes, pages, styles, {
            className: 'word-page', inWrapper: false, useBase64URL: true,
            ignoreWidth: false, ignoreHeight: false, ignoreFonts: false,
            renderHeaders: true, renderFooters: true, renderAltChunks: false,
            breakPages: true, experimental: true,
        });
        const rendered = [...pages.querySelectorAll('section.word-page')];
        if (!rendered.length) throw new Error('This Word template has no readable pages.');
        if (allowHyperlinks) pages.querySelectorAll('a').forEach(link => link.removeAttribute('href'));
        // Legacy Word drawings can render as SVG wrappers. Store them as images
        // so the HTML sanitizer does not remove logos and other embedded artwork.
        for (const svg of pages.querySelectorAll('svg')) {
            const image = document.createElement('img');
            const embedded = svg.querySelector('image');
            const source = embedded?.getAttribute('href') || embedded?.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
            if (svg.children.length === 1 && source?.startsWith('data:image/')) {
                image.src = source;
            } else {
                image.src = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => reject(new Error('Unable to render an image in this template.'));
                    reader.readAsDataURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
                });
            }
            image.style.cssText = svg.style.cssText;
            image.alt = '';
            svg.replaceWith(image);
        }
        // docx-preview does not render Word page borders; preserve them separately.
        rendered.forEach((page, index) => {
            const section = sections[Math.min(index, sections.length - 1)];
            const borders = section?.getElementsByTagNameNS(namespace, 'pgBorders')[0];
            if (!borders) return;
            const border = document.createElement('div');
            border.className = 'word-page-border';
            border.style.cssText = 'position:absolute;pointer-events:none;box-sizing:border-box';
            for (const side of ['top', 'right', 'bottom', 'left']) {
                const definition = borders.getElementsByTagNameNS(namespace, side)[0];
                const attr = name => definition?.getAttributeNS(namespace, name);
                const kind = attr('val');
                const space = Number(attr('space') || 0);
                const fromText = borders.getAttributeNS(namespace, 'offsetFrom') !== 'page';
                const margin = parseFloat(page.style['padding' + side[0].toUpperCase() + side.slice(1)]) || 0;
                border.style[side] = (fromText ? Math.max(0, margin - space) : space) + 'pt';
                if (!definition || ['nil', 'none'].includes(kind)) continue;
                const color = /^[0-9a-f]{6}$/i.test(attr('color')) ? '#' + attr('color') : '#000';
                const line = ({ double: 'double', dotted: 'dotted', dashed: 'dashed' })[kind] || 'solid';
                border.style['border' + side[0].toUpperCase() + side.slice(1)] = `${Number(attr('sz') || 4) / 8}pt ${line} ${color}`;
            }
            page.append(border);
        });
        const first = rendered[0];
        const width = first.style.width || '612pt';
        const height = first.style.minHeight || '792pt';
        const layout = `<style>
html,body{margin:0;padding:0;background:#fff}body{font-family:'Times New Roman',serif}
#word-template-layout{margin:0 auto;width:max-content}
section.word-page{position:relative;box-sizing:border-box;flex:none;margin:0 auto;overflow:hidden}
@page{size:${width} ${height};margin:0}
@media print{section.word-page{margin:0;box-shadow:none;break-after:page}section.word-page:last-child{break-after:auto}}
</style>`;
        return '<!doctype html><html><head><meta charset="utf-8">' + styles.innerHTML + layout
            + '</head><body><main id="word-template-layout">' + pages.innerHTML + '</main></body></html>';
    } finally { host.remove(); }
}
