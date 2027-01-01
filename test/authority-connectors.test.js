/* eslint-disable no-unused-expressions */
import { expect } from '@open-wc/testing';
import sinon from 'sinon';

import { Registry, parseFieldsConfig, slugify } from '../src/authority/registry.js';
import { Custom } from '../src/authority/custom.js';

/**
 * Unit tests for the authority connectors' id handling and for the local-register copy
 * contract implemented by Custom (see custom.js and Registry.buildProperties).
 *
 * These are the parts that decide which connector a *given id* belongs to and what gets
 * copied into the local register when a user picks a match. They are deliberately tested
 * without any network access (fetch is stubbed, connector methods are replaced) so the
 * contract is pinned independently of lobid.org/geonames.org availability.
 */

function connectorEl(attrs = {}) {
  const el = document.createElement('pb-authority');
  Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
  return el;
}

/**
 * Builds a <pb-authority connector="Custom"> with the given nested connector elements,
 * mirroring how annotate-tei.html wires them (outer Custom, nested GND/GeoNames/
 * ReconciliationService).
 */
function customEl(attrs, nested) {
  const el = connectorEl(attrs);
  nested.forEach(child => el.appendChild(connectorEl(child)));
  return el;
}

describe('Registry: prefix handling', () => {
  it('strips a prefix only when the id actually carries it', () => {
    const registry = new Registry(connectorEl({ name: 'person', prefix: 'gnd' }));
    expect(registry.stripPrefix('gnd-123')).to.equal('123');
    // An id that came from another connector (or from the local register) must be passed
    // through untouched - the old unconditional `substring(prefix.length + 1)` mangled
    // 'kbga-actors-1' into '-actors-1' and produced requests for nonexistent records.
    expect(registry.stripPrefix('kbga-actors-1')).to.equal('kbga-actors-1');
    expect(registry.stripPrefix('gnd')).to.equal('gnd');
  });

  it('accepts an id only if a configured prefix matches', () => {
    const prefixed = new Registry(connectorEl({ name: 'person', prefix: 'gnd' }));
    expect(prefixed.accepts('gnd-123')).to.be.true;
    expect(prefixed.accepts('kbga-actors-1')).to.be.false;

    // Without a prefix a connector accepts whatever it is given (that is how the
    // unprefixed ReconciliationService connector is expected to behave).
    const unprefixed = new Registry(connectorEl({ name: 'person' }));
    expect(unprefixed.accepts('anything')).to.be.true;
    expect(unprefixed.stripPrefix('anything')).to.equal('anything');
  });
});

describe('Registry: fields mapping', () => {
  it('maps ref/key/link from the candidate item and slugifies only the label', async () => {
    const registry = new Registry(
      connectorEl({ name: 'place', fields: 'ref=id,key=label,link=link' }),
    );
    const properties = await registry.buildProperties({
      id: 'kbga-places-233',
      label: 'Bern (Kanton)',
      link: 'https://example.org/bern',
    });
    expect(properties).to.deep.equal({
      ref: 'kbga-places-233',
      key: 'Bern-Kanton',
      link: 'https://example.org/bern',
    });
    expect(slugify('Bern (Kanton)')).to.equal('Bern-Kanton');
    expect(parseFieldsConfig('ref=id,key=label')).to.deep.equal([
      { target: 'ref', source: 'id' },
      { target: 'key', source: 'label' },
    ]);
  });

  it('omits a target whose source has no value on this candidate', async () => {
    const registry = new Registry(connectorEl({ name: 'place', fields: 'ref=id,link=link' }));
    const properties = await registry.buildProperties({ id: 'kbga-places-233', label: 'Bern' });
    expect(properties).to.deep.equal({ ref: 'kbga-places-233' });
  });
});

describe('Registry: provenance of a match', () => {
  it("maps `connector` to the connector's prefix, which names the authority", async () => {
    const registry = new Registry(
      connectorEl({
        name: 'term',
        connector: 'GND',
        prefix: 'gnd',
        fields: 'link=link,source=connector',
      }),
    );
    const properties = await registry.buildProperties({
      id: 'gnd-118540238',
      label: 'Goethe',
      link: 'https://d-nb.info/gnd/118540238',
    });
    expect(properties).to.deep.equal({
      link: 'https://d-nb.info/gnd/118540238',
      source: 'gnd',
    });
  });

  it('lets a connector name its source explicitly, e.g. a service which has no prefix', async () => {
    const registry = new Registry(
      connectorEl({
        name: 'person',
        connector: 'ReconciliationService',
        source: 'tp-reconc',
        fields: 'source=connector',
      }),
    );
    expect((await registry.buildProperties({ id: 'kbga-actors-27' })).source).to.equal('tp-reconc');
  });

  it("falls back to the connector's type when it has neither prefix nor source", async () => {
    const gnd = new Registry(
      connectorEl({ name: 'term', connector: 'GND', fields: 'source=connector' }),
    );
    expect((await gnd.buildProperties({ id: 'gnd-1' })).source).to.equal('gnd');

    const service = new Registry(
      connectorEl({
        name: 'person',
        connector: 'ReconciliationService',
        fields: 'source=connector',
      }),
    );
    expect((await service.buildProperties({ id: 'kbga-actors-27' })).source).to.equal(
      'reconciliation',
    );
  });

  it('leaves ordinary item properties alone, so `provider` is still available as a source', async () => {
    const registry = new Registry(
      connectorEl({ name: 'term', connector: 'GND', prefix: 'gnd', fields: 'source=provider' }),
    );
    expect((await registry.buildProperties({ id: 'gnd-1', provider: 'GND' })).source).to.equal(
      'GND',
    );
  });

  it('writes nothing when the mapping asks for the source but the connector is unnamed', async () => {
    const registry = new Registry(connectorEl({ fields: 'source=connector' }));
    expect(await registry.buildProperties({ id: 'x' })).to.deep.equal({});
  });
});

describe('Registry: identity pairs derived from the page convention', () => {
  it('appends the id and label pair when the mapping names neither', async () => {
    const registry = new Registry(connectorEl({ name: 'person', fields: 'link=link' }));
    registry.setIdentity({ key: 'ref', label: 'key' });

    expect(registry.effectiveFields()).to.deep.equal([
      { target: 'link', source: 'link' },
      { target: 'ref', source: 'id' },
      { target: 'key', source: 'label' },
    ]);
    const properties = await registry.buildProperties({
      id: 'kbga-actors-27',
      label: 'Thurneysen, Eduard',
      link: 'https://example.org/27',
    });
    expect(properties).to.deep.equal({
      link: 'https://example.org/27',
      ref: 'kbga-actors-27',
      key: 'Thurneysen-Eduard',
    });
  });

  it('derives the id only in the legacy convention, which has no label attribute', async () => {
    const registry = new Registry(connectorEl({ name: 'place', fields: 'link=link' }));
    registry.setIdentity({ key: 'key' });

    expect(registry.effectiveFields()).to.deep.equal([
      { target: 'link', source: 'link' },
      { target: 'key', source: 'id' },
    ]);
  });

  it('derives the full pair for a connector which declares no fields at all', () => {
    const registry = new Registry(connectorEl({ name: 'person' }));
    registry.setIdentity({ key: 'ref', label: 'key' });
    expect(registry.effectiveFields()).to.deep.equal([
      { target: 'ref', source: 'id' },
      { target: 'key', source: 'label' },
    ]);
  });

  it('leaves a mapping that names the identity alone', async () => {
    const registry = new Registry(
      connectorEl({ name: 'person', fields: 'ref=id,key=label,link=link' }),
    );
    registry.setIdentity({ key: 'ref', label: 'key' });
    expect(registry.effectiveFields()).to.deep.equal([
      { target: 'ref', source: 'id' },
      { target: 'key', source: 'label' },
      { target: 'link', source: 'link' },
    ]);
  });

  it('treats any target mapped from the id as covering it, but still derives the label', () => {
    const registry = new Registry(connectorEl({ name: 'person', fields: 'myref=id' }));
    registry.setIdentity({ key: 'ref', label: 'key' });
    expect(registry.effectiveFields()).to.deep.equal([
      { target: 'myref', source: 'id' },
      { target: 'key', source: 'label' },
    ]);
  });

  it('derives nothing on a page which declares no convention (unchanged behaviour)', async () => {
    const withExtras = new Registry(connectorEl({ name: 'place', fields: 'link=link' }));
    expect(withExtras.effectiveFields()).to.deep.equal([{ target: 'link', source: 'link' }]);

    const withoutFields = new Registry(connectorEl({ name: 'place' }));
    expect(withoutFields.effectiveFields()).to.deep.equal([{ target: 'key', source: 'id' }]);
    expect(await withoutFields.buildProperties({ id: 'kbga-places-233' })).to.deep.equal({
      key: 'kbga-places-233',
    });
  });
});

describe('Custom: nested connector field mappings', () => {
  let fetchStub;

  beforeEach(() => {
    // Custom.query() asks the local register first; the nested connectors' own query() is
    // replaced per test, so this stub only ever answers that first request.
    fetchStub = sinon.stub(window, 'fetch').resolves({ ok: true, json: async () => [] });
  });

  afterEach(() => {
    fetchStub.restore();
  });

  /**
   * A person Custom with the page's id+label convention declared, as annotate-tei.html wires it.
   */
  function personWithMappings(wrapperFields, nested) {
    const custom = new Custom(
      '/exist/apps/tp-reconc',
      customEl({ name: 'person', connector: 'Custom', fields: wrapperFields }, nested),
    );
    custom.setIdentity({ key: 'ref', label: 'key' });
    fetchStub.resetHistory();
    return custom;
  }

  const reconciliation = {
    connector: 'ReconciliationService',
    endpoint: '/api/reconcile',
    type: 'person',
  };

  it('tags each result with the nested connector it came from', async () => {
    const custom = personWithMappings('link=link', [
      reconciliation,
      { connector: 'GND', prefix: 'gnd' },
    ]);
    custom._connectors[0].query = async () => ({
      totalItems: 1,
      items: [{ id: 'kbga-actors-27', label: 'Thurneysen', register: 'person' }],
    });
    custom._connectors[1].query = async () => ({
      totalItems: 1,
      items: [{ id: 'gnd-118540238', label: 'Goethe', register: 'person' }],
    });

    const { items } = await custom.query('x');
    expect(items.map(item => item.origin)).to.deep.equal([0, 1]);
  });

  it("applies a nested connector's own mapping to the matches it produced", async () => {
    const custom = personWithMappings('link=link,gnd=extend:gnd', [
      { ...reconciliation, fields: 'thesaurus=extend:thesaurus' },
      { connector: 'GND', prefix: 'gnd' },
    ]);
    custom._connectors[0].query = async () => ({
      totalItems: 1,
      items: [
        {
          id: 'kbga-actors-27',
          label: 'Thurneysen, Eduard',
          link: 'https://example.org/27',
          register: 'person',
        },
      ],
    });
    custom._connectors[1].query = async () => ({
      totalItems: 1,
      items: [
        {
          id: 'gnd-118540238',
          label: 'Goethe',
          link: 'https://d-nb.info/gnd/118540238',
          register: 'person',
        },
      ],
    });
    // Custom delegates extend lookups to the nested connectors; stub the delegation so this
    // test is about what the merged mapping asks for, not about a remote service.
    custom.fetchExtend = async () => ({
      gnd: 'https://d-nb.info/gnd/118540238',
      thesaurus: 'https://example.org/thesaurus/2',
    });

    const { items } = await custom.query('x');
    expect(await custom.buildProperties(items[0])).to.deep.equal({
      link: 'https://example.org/27',
      gnd: 'https://d-nb.info/gnd/118540238',
      thesaurus: 'https://example.org/thesaurus/2',
      ref: 'kbga-actors-27',
      key: 'Thurneysen-Eduard',
    });
    // Same wrapper, other nested connector, which declares no mapping of its own: no thesaurus.
    expect(await custom.buildProperties(items[1])).to.deep.equal({
      link: 'https://d-nb.info/gnd/118540238',
      gnd: 'https://d-nb.info/gnd/118540238',
      ref: 'gnd-118540238',
      key: 'Goethe',
    });
  });

  it('lets the nested mapping win for a target both declare', async () => {
    const custom = personWithMappings('ref=id,key=label', [
      { connector: 'GND', prefix: 'gnd', fields: 'key=link' },
    ]);
    const properties = await custom.buildProperties({
      id: 'gnd-118540238',
      label: 'Goethe',
      link: 'https://d-nb.info/gnd/118540238',
      origin: 0,
    });
    expect(properties).to.deep.equal({
      ref: 'gnd-118540238',
      key: 'https://d-nb.info/gnd/118540238',
    });
  });

  it('uses the wrapper mapping for a local register hit, which no nested connector produced', async () => {
    const custom = personWithMappings('link=link', [
      { ...reconciliation, fields: 'thesaurus=extend:thesaurus' },
    ]);
    custom.fetchExtend = async () => ({ thesaurus: 'https://example.org/thesaurus/2' });
    const properties = await custom.buildProperties({
      id: 'kbga-actors-27',
      label: 'Thurneysen, Eduard',
      link: 'https://example.org/27',
    });
    expect(properties).to.deep.equal({
      link: 'https://example.org/27',
      ref: 'kbga-actors-27',
      key: 'Thurneysen-Eduard',
    });
  });

  it("records the match's provenance: the nested connector's own name, or the register", async () => {
    const custom = personWithMappings('link=link,source=connector', [
      { ...reconciliation, source: 'tp-reconc' },
      { connector: 'GND', prefix: 'gnd' },
    ]);
    custom._connectors[0].query = async () => ({
      totalItems: 1,
      items: [{ id: 'kbga-actors-27', label: 'Thurneysen', register: 'person' }],
    });
    custom._connectors[1].query = async () => ({
      totalItems: 1,
      items: [{ id: 'gnd-118540238', label: 'Goethe', register: 'person' }],
    });

    const { items } = await custom.query('x');
    expect(
      (await custom.buildProperties(items[0])).source,
      'a match from the nested reconciliation service names that service',
    ).to.equal('tp-reconc');
    expect((await custom.buildProperties(items[1])).source, 'a GND match names GND').to.equal(
      'gnd',
    );
    // No origin: this item was produced by the wrapper from its own register, which is the
    // authority that answered - so the register, prefixed as such, not the generic "custom".
    expect(
      (await custom.buildProperties({ id: 'kbga-actors-403', label: 'Barth', register: 'person' }))
        .source,
      'a local register hit names the register',
    ).to.equal('register_person');
  });

  it('prefixes a local hit with the register so it cannot be mistaken for an external authority', async () => {
    // An authority actually called "person" would otherwise be indistinguishable from a hit in
    // this app's own "person" register, even though only one of them is local data.
    const custom = personWithMappings('source=connector', []);
    expect((await custom.buildProperties({ id: 'kbga-actors-403' })).source).to.equal(
      'register_person',
    );
  });

  it('lets the wrapper name the source of its local hits', async () => {
    const custom = new Custom(
      '/exist/apps/tp-reconc',
      customEl(
        { name: 'person', connector: 'Custom', source: 'local', fields: 'source=connector' },
        [],
      ),
    );
    expect((await custom.buildProperties({ id: 'kbga-actors-403' })).source).to.equal('local');
  });
});

describe('Custom: local register copy contract', () => {
  let fetchStub;

  beforeEach(() => {
    fetchStub = sinon.stub(window, 'fetch').resolves({
      ok: true,
      json: async () => ({ id: 'gnd-999', strings: [], details: '' }),
    });
  });

  afterEach(() => {
    fetchStub.restore();
  });

  /**
   * A Custom wrapping two connectors: an unprefixed one that can only answer with an id
   * (like ReconciliationService.getRecord() when /extend knows nothing about the id), and
   * a prefixed GND one that has the actual record.
   */
  function twoConnectorCustom() {
    const custom = new Custom(
      '/exist/apps/tp-reconc',
      customEl({ name: 'person', connector: 'Custom', fields: 'ref=id,gnd=extend:gnd' }, [
        { connector: 'ReconciliationService', endpoint: '/api/reconcile', type: 'person' },
        { connector: 'GND', prefix: 'gnd' },
      ]),
    );
    // Constructing ReconciliationService already fetched its manifest; only calls made by
    // the behaviour under test should count below.
    fetchStub.resetHistory();
    return custom;
  }

  it("skips an id-only record and copies the next connector's real record instead", async () => {
    const custom = twoConnectorCustom();
    custom._connectors[0].getRecord = async id => ({ id });
    custom._connectors[1].getRecord = async () => ({
      id: '999',
      name: 'Goethe, Johann Wolfgang von',
      gnd: 'https://d-nb.info/gnd/118540238',
    });

    await custom.select({
      id: 'gnd-999',
      label: 'Goethe, Johann Wolfgang von',
      provider: 'GND',
      register: 'person',
    });

    expect(fetchStub.calledOnce).to.be.true;
    const [url, options] = fetchStub.firstCall.args;
    expect(url).to.equal('/exist/apps/tp-reconc/api/register/person/gnd-999');
    const body = JSON.parse(options.body);
    // The real record, not the id-only stub.
    expect(body.name).to.equal('Goethe, Johann Wolfgang von');
    expect(body.gnd).to.equal('https://d-nb.info/gnd/118540238');
    // Provenance is carried into the copy, and the id is the register id (prefixed),
    // not the connector's stripped one.
    expect(body.source).to.equal('GND');
    expect(body.id).to.equal('gnd-999');
  });

  it('fills in a name from the candidate label when the connector record has none', async () => {
    const custom = twoConnectorCustom();
    custom._connectors[0].accepts = () => false;
    custom._connectors[1].getRecord = async () => ({ id: '999', note: 'a note' });

    await custom.select({
      id: 'gnd-999',
      label: 'Goethe, Johann Wolfgang von',
      provider: 'GND',
      register: 'person',
    });

    const body = JSON.parse(fetchStub.firstCall.args[1].body);
    expect(body.name).to.equal('Goethe, Johann Wolfgang von');
    expect(body.note).to.equal('a note');
  });

  it('does not POST anything when no connector accepts the id', async () => {
    const custom = twoConnectorCustom();
    custom._connectors[0].accepts = () => false;
    const gnd = sinon.spy();
    custom._connectors[1].getRecord = gnd;

    await custom.select({
      id: 'kbga-actors-403',
      label: 'Thurneysen, Eduard',
      provider: 'local',
      register: 'person',
    });

    expect(gnd.called).to.be.false;
    expect(fetchStub.called).to.be.false;
  });

  it('does not POST an empty record when every accepting connector answers with the id only', async () => {
    const custom = twoConnectorCustom();
    custom._connectors[0].getRecord = async id => ({ id });
    custom._connectors[1].accepts = () => false;

    await custom.select({ id: 'gnd-999', label: 'Someone', provider: 'GND', register: 'person' });

    expect(fetchStub.called).to.be.false;
  });

  it('never asks a connector for extend properties of an id it does not own', async () => {
    const custom = twoConnectorCustom();
    custom._connectors[0].accepts = () => false;
    const gndExtend = sinon.spy(async () => ({}));
    custom._connectors[1].fetchExtend = gndExtend;

    const values = await custom.fetchExtend('kbga-places-233', ['link']);

    expect(gndExtend.called).to.be.false;
    expect(values).to.deep.equal({});
  });
});

/**
 * What the click-to-view popup shows for an entity that is already annotated in a document.
 *
 * The document only carries the entity's *identity* (keyMap -> `ref`, plus `key`/`link`); the
 * prose is resolved on demand: Custom.info() asks the local register first and falls back to
 * the authority that owns the id. Exactly one of those two sources answers in practice, which
 * is what makes a document readable both with and without a local copy - and it is why the
 * local register is not needed to *render* a document (see annotations.xml, "What is copied
 * into a local register entry").
 */
describe('Custom: detail lookup (what the popup shows)', () => {
  let fetchStub;

  beforeEach(() => {
    fetchStub = sinon.stub(window, 'fetch');
  });

  afterEach(() => {
    fetchStub.restore();
  });

  /** person = an unprefixed ReconciliationService plus the prefixed GND connector, as in annotate-tei.html */
  function personCustom() {
    const custom = new Custom(
      '/exist/apps/tp-reconc',
      customEl({ name: 'person', connector: 'Custom', fields: 'ref=id,key=label,link=link' }, [
        { connector: 'ReconciliationService', endpoint: '/api/reconcile', type: 'person' },
        { connector: 'GND', prefix: 'gnd' },
      ]),
    );
    fetchStub.resetHistory();
    return custom;
  }

  it('renders the local entry and asks no authority when the register has it', async () => {
    const custom = personCustom();
    const asked = [];
    custom._connectors.forEach(c => {
      c.info = async () => {
        asked.push(c.name);
        return {};
      };
    });
    fetchStub.resolves({
      ok: true,
      status: 200,
      json: async () => ({ id: 'gnd-999', strings: ['Goethe'], details: '<p>prose</p>' }),
    });

    const container = document.createElement('div');
    const info = await custom.info('gnd-999', container);

    expect(fetchStub.firstCall.args[0]).to.equal(
      '/exist/apps/tp-reconc/api/register/person/gnd-999',
    );
    expect(container.innerHTML).to.equal('<p>prose</p>');
    expect(info.id).to.equal('gnd-999');
    expect(info.strings).to.deep.equal(['Goethe']);
    // The register is authoritative for its own entries: no external round trip at all.
    expect(asked).to.deep.equal([]);
  });

  it('falls back to the authority that owns the id when the register answers 404', async () => {
    const custom = personCustom();
    const asked = [];
    // ReconciliationService is unprefixed, so it accepts anything and is asked first; GND owns
    // gnd-* ids. The connector that resolves last is the one whose HTML the user sees.
    custom._connectors[0].info = async () => {
      asked.push('ReconciliationService');
      return {};
    };
    custom._connectors[1].info = async (id, container) => {
      asked.push('GND');
      container.innerHTML = '<h3>Goethe</h3>';
      return { id, strings: ['Goethe'] };
    };
    fetchStub.resolves({ ok: false, status: 404, json: async () => ({}) });

    const container = document.createElement('div');
    await custom.info('gnd-999', container);

    expect(asked).to.deep.equal(['ReconciliationService', 'GND']);
    expect(container.innerHTML).to.equal('<h3>Goethe</h3>');

    // ...and a connector that does not own the id is never asked about it.
    asked.length = 0;
    custom._connectors[0].info = async () => {
      asked.push('ReconciliationService');
      return {};
    };
    await custom.info('kbga-actors-403', document.createElement('div'));
    expect(asked).to.deep.equal(['ReconciliationService']);
  });

  it('rejects when the register has no entry and every connector declines', async () => {
    const custom = personCustom();
    custom._connectors.forEach(c => {
      c.info = async () => {
        throw new Error('not found');
      };
    });
    fetchStub.resolves({ ok: false, status: 404, json: async () => ({}) });

    let rejected = false;
    await custom.info('gnd-999', document.createElement('div')).catch(() => {
      rejected = true;
    });
    expect(rejected).to.be.true;
  });
});

describe('Custom: repeated operations are deterministic', () => {
  let fetchStub;

  beforeEach(() => {
    fetchStub = sinon.stub(window, 'fetch').resolves({
      ok: true,
      status: 200,
      json: async () => ({ status: 'found' }),
    });
  });

  afterEach(() => {
    fetchStub.restore();
  });

  it('POSTs byte-identical copies for a repeated selection of the same match', async () => {
    const custom = new Custom(
      '/exist/apps/tp-reconc',
      customEl({ name: 'person', connector: 'Custom', fields: 'ref=id,key=label,link=link' }, [
        { connector: 'GND', prefix: 'gnd' },
      ]),
    );
    custom._connectors[0].getRecord = async () => ({
      id: '999',
      name: 'Goethe, Johann Wolfgang von',
      gnd: 'https://d-nb.info/gnd/118540238',
    });
    const item = {
      id: 'gnd-999',
      label: 'Goethe, Johann Wolfgang von',
      provider: 'GND',
      register: 'person',
    };

    await custom.select(item);
    await custom.select(item);

    expect(fetchStub.callCount).to.equal(2);
    const [[url1, opts1], [url2, opts2]] = fetchStub.getCalls().map(c => c.args);
    expect(url2).to.equal(url1);
    // A second selection must not produce a different snapshot than the first; on the server
    // an existing entry is left untouched and answers {status: "found"} instead.
    expect(opts2.body).to.equal(opts1.body);
  });

  it('maps the same candidate to the same properties every time', async () => {
    const registry = new Registry(
      connectorEl({ name: 'person', fields: 'ref=id,key=label,link=link' }),
    );
    const item = {
      id: 'gnd-118540238',
      label: 'Goethe, Johann Wolfgang von',
      link: 'https://d-nb.info/gnd/118540238',
    };

    const first = await registry.buildProperties(item);
    const second = await registry.buildProperties(item);

    expect(second).to.deep.equal(first);
    expect(first).to.deep.equal({
      ref: 'gnd-118540238',
      key: 'Goethe-Johann-Wolfgang-von',
      link: 'https://d-nb.info/gnd/118540238',
    });
  });
});
