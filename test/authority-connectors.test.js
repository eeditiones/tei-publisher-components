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
      customEl(
        { name: 'person', connector: 'Custom', fields: 'ref=id,gnd=extend:gnd' },
        [
          { connector: 'ReconciliationService', endpoint: '/api/reconcile', type: 'person' },
          { connector: 'GND', prefix: 'gnd' },
        ],
      ),
    );
    // Constructing ReconciliationService already fetched its manifest; only calls made by
    // the behaviour under test should count below.
    fetchStub.resetHistory();
    return custom;
  }

  it('skips an id-only record and copies the next connector\'s real record instead', async () => {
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
