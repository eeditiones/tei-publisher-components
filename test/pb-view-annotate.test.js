/* eslint-disable no-unused-expressions */
import { fixture, expect, html, waitUntil } from '@open-wc/testing';

import '../src/pb-document.js';
import '../src/pb-view-annotate.js';

describe('pb-view-annotate tooltip', () => {
  // without disable-history the view would write its ODD into the shared history
  // state (and URL), which later tests' pb-document elements would pick up
  async function annotatedSpan() {
    const container = await fixture(html`
      <div>
        <pb-document id="annotate-doc" path="test.xml" odd="teipublisher" disable-history></pb-document>
        <pb-view-annotate src="annotate-doc" disable-history></pb-view-annotate>
      </div>
    `);
    const el = container.querySelector('pb-view-annotate');
    await el.updateComplete;
    const view = el.shadowRoot.getElementById('view');
    const span = document.createElement('span');
    span.className = 'annotation annotation-person';
    span.dataset.type = 'person';
    span.dataset.annotation = JSON.stringify({ role: 'author' });
    span.textContent = 'Karl Barth';
    view.appendChild(span);
    // normally set once the annotation colours are configured
    el._annotationColors = el._annotationColors || new Map();
    el._createTooltip(span);
    return { el, span };
  }

  it('opens a popup with the annotation toolbar on click', async () => {
    const { span } = await annotatedSpan();
    const popup = span._pbPopup;
    expect(popup).to.exist;
    expect(popup.state.isVisible).to.be.false;

    span.click();
    await waitUntil(() => popup.state.isShown, 'popup not shown');
    expect(popup.popper.matches(':popover-open')).to.be.true;
    const box = popup.popper.querySelector('.pb-popover-box');
    expect(box.getAttribute('data-theme')).to.equal('light-border');
    expect(box.querySelector('.annotation-popup .toolbar')).to.exist;
    expect(box.querySelector('.annotation-type')).to.have.text('person');
    expect(box.querySelector('.info table')).to.contain.text('role');
    // the light-border theme is loaded into the view's shadow root: white background
    expect(getComputedStyle(box).backgroundColor).to.equal('rgb(255, 255, 255)');

    // a second click on the annotation keeps the popup open
    span.click();
    expect(popup.state.isVisible).to.be.true;

    // a click outside closes it
    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerType: 'mouse' }),
    );
    expect(popup.state.isVisible).to.be.false;
  });

  it('replaces the popup when markers are repainted', async () => {
    const { el, span } = await annotatedSpan();
    const popup = span._pbPopup;
    el._paintMarkers();
    expect(popup.state.isDestroyed).to.be.true;
    expect(popup.popper.isConnected).to.be.false;
    expect(span._pbPopup).to.exist.and.not.equal(popup);
  });
});

describe('pb-view-annotate: entity id attribute', () => {
  async function viewWith(attrs = {}) {
    const container = await fixture(html`
      <div>
        <pb-document id="key-doc" path="test.xml" odd="teipublisher" disable-history></pb-document>
        <pb-view-annotate src="key-doc" disable-history></pb-view-annotate>
      </div>
    `);
    const el = container.querySelector('pb-view-annotate');
    Object.keys(attrs).forEach(name => {
      el[name] = attrs[name];
    });
    await el.updateComplete;
    return el;
  }

  it('defaults to @ref with no label attribute (upstream behaviour)', async () => {
    const el = await viewWith();
    expect(el.key).to.equal('ref');
    expect(el.label).to.equal('');
  });

  it('reads the id from the configured attribute first', async () => {
    const el = await viewWith({ key: 'ref', label: 'key' });
    expect(el.getId({ ref: 'kbga-actors-27', key: 'Barth-Karl' }, 'person')).to.equal(
      'kbga-actors-27',
    );
    expect(el.getIdAttribute({ ref: 'kbga-actors-27', key: 'Barth-Karl' }, 'person')).to.equal(
      'ref',
    );
  });

  it('falls back to the other attribute when the configured one is absent', async () => {
    // A document written under the other convention must still resolve - e.g. the demo
    // documents that carry only a GND @ref, read by an app configured to write @key.
    const el = await viewWith({ key: 'key', label: 'ref' });
    expect(el.getId({ ref: 'http://d-nb.info/gnd/118647172' }, 'person')).to.equal(
      'http://d-nb.info/gnd/118647172',
    );
    // ...and reports @ref, not the configured @key, as the attribute holding it
    expect(el.getIdAttribute({ ref: 'kbga-actors-27' }, 'person')).to.equal('ref');
    // The configured attribute still wins when both are present: with key="key" a non-empty
    // @key is an id, because that is what the upstream convention means.
    expect(el.getId({ ref: 'kbga-actors-27', key: 'Barth-Karl' }, 'person')).to.equal(
      'Barth-Karl',
    );
    expect(el.getIdAttribute({ ref: 'kbga-actors-27', key: 'Barth-Karl' }, 'person')).to.equal(
      'key',
    );
  });

  it('falls back to @key in legacy mode', async () => {
    const el = await viewWith({ key: 'ref', label: 'key' });
    expect(el.getId({ key: 'Barth-Karl' }, 'person')).to.equal('Barth-Karl');
    expect(el.getIdAttribute({ key: 'Barth-Karl' }, 'person')).to.equal('key');
  });

  it('prefers the key-map override and still falls back', async () => {
    const el = await viewWith({ key: 'ref', label: 'key', keyMap: { place: 'corresp' } });
    expect(el.getIdCandidates('place')).to.deep.equal(['corresp', 'ref', 'key']);
    expect(el.getId({ corresp: '#p1', ref: 'kbga-places-54' }, 'place')).to.equal('#p1');
    expect(el.getId({ ref: 'kbga-places-54' }, 'place')).to.equal('kbga-places-54');
    expect(el.getIdCandidates('person')).to.deep.equal(['ref', 'key']);
  });

  it('does not report an empty attribute as holding the id', async () => {
    const el = await viewWith({ key: 'ref', label: 'key' });
    expect(el.getId({ ref: '', key: 'Barth-Karl' }, 'person')).to.equal('Barth-Karl');
    expect(el.getId({ ref: '', key: '' }, 'person')).to.be.undefined;
    expect(el.getIdAttribute({ ref: '', key: '' }, 'person')).to.equal('ref');
  });
});
