import { Registry } from './registry.js';
// eslint-disable-next-line import/no-cycle
import { createConnectors } from './connectors.js';

export class Custom extends Registry {
  constructor(endpoint, configElem) {
    super(configElem);
    this._editable = configElem.hasAttribute('edit');
    this._endpoint = endpoint;
    this._connectors = createConnectors(endpoint, configElem);
    this._connectors.forEach(connector => {
      connector.name = this.name;
    });
    console.log(
      'custom connector: endpoint: %s; using authorities: %o',
      this._endpoint,
      this._connectors,
    );
  }

  get editable() {
    return this._editable;
  }

  /**
   * The entries this wrapper serves from its own register are *that register's* entries, so the
   * reserved `connector` source resolves to the register rather than to the generic "custom" -
   * the register is the authority that answered. Prefixed `register_<name>` (matching the
   * `/api/register/<name>` route the entries come from), so a local hit stays distinguishable
   * from any *external* authority called e.g. "person", and so the token says what kind of
   * authority answered rather than only which one.
   *
   * An explicit `source` attribute on the wrapper still wins, and matches of nested connectors
   * name those connectors instead (see buildProperties). A wrapper without a `name` (and thus
   * without a register) falls back to its type, like any other connector.
   *
   * @param {Element} configElem the <pb-authority connector="Custom"> element
   * @returns {string}
   */
  resolveConnectorId(configElem) {
    const declared = (configElem.getAttribute('source') || '').trim();
    if (declared) {
      return declared;
    }
    return this._register ? `register_${this._register}` : super.resolveConnectorId(configElem);
  }

  async query(key) {
    return new Promise(resolve => {
      fetch(
        `${this._endpoint}/api/register/search/${this._register}?query=${encodeURIComponent(key)}`,
      )
        .then(response => response.json())
        .then(async json => {
          let results = [];
          const localResults = new Set();
          json.forEach(item => {
            results.push({
              register: this._register,
              id: item.id,
              label: item.label,
              link: item.link,
              details: item.details,
              provider: 'local',
            });
            localResults.add(item.id);
          });
          let totalItems = json.length;

          for (const [origin, connector] of this._connectors.entries()) {
            // eslint-disable-next-line no-await-in-loop
            const dr = await connector.query(key);
            results = results.concat(
              dr.items
                .filter(result => !localResults.has(result.id))
                // Remember which wrapped connector produced this item: buildProperties() uses
                // it to apply that connector's own `fields` (see effectiveFields). A number, so
                // an item stays plain data.
                .map(result => ({ ...result, origin })),
            );
            totalItems += dr.totalItems;
          }
          resolve({
            totalItems,
            items: results,
          });
        });
    });
  }

  /**
   * Apply the mapping that belongs to the match: a nested connector which declares its own
   * `fields` gets to decide the targets it names (it knows best what its service returns),
   * everything else falls back to this wrapper's mapping, and the page's identity convention is
   * filled in by Registry.effectiveFields if neither names it. A local register hit is produced
   * by this wrapper itself, so it uses the wrapper's mapping throughout.
   *
   * The reserved `connector` source (see Registry.connectorId) resolves per match, not per
   * wrapper: a target the mapping records as the match's provenance names the nested connector
   * which produced the item, or `register_<name>` for a local hit - otherwise `@source` would
   * claim the wrapper for every authority it federates.
   *
   * @param {Object} item one result item as returned by query() - carrying `origin`, the index
   *   of the nested connector it came from
   * @returns {Promise<Object.<string, string>>} promise resolving to the properties map
   */
  async buildProperties(item) {
    const origin = Number.isInteger(item.origin) ? this._connectors[item.origin] : null;
    return this.resolveProperties(
      item,
      this.effectiveFields(origin ? origin.declaredFields : []),
      origin ? origin.connectorId : this._connectorId,
    );
  }

  info(key, container) {
    if (!key) {
      return Promise.resolve({});
    }
    const id = key;
    return new Promise((resolve, reject) => {
      fetch(`${this._endpoint}/api/register/${this._register}/${encodeURIComponent(id)}`).then(
        async response => {
          if (response.ok) {
            const json = await response.json();
            container.innerHTML = json.details;
            resolve({
              id: json.id,
              strings: json.strings,
              editable: this._editable,
            });
            return;
          }
          if (response.status === 404) {
            for (const connector of this._connectors) {
              // Only ask a connector about an id it could have produced itself; a prefixed
              // connector handed a local register id would otherwise look up nonsense.
              if (!connector.accepts(key)) {
                continue;
              }
              try {
                // eslint-disable-next-line no-await-in-loop
                const cr = await connector.info(key, container);
                if (cr) {
                  resolve(cr);
                }
              } catch (e) {
                // not found: continue
              }
            }
          }
          reject();
        },
      );
    });
  }

  /**
   * True if `record` carries anything beyond its id - i.e. it is worth copying into the
   * local register. A nested ReconciliationService's getRecord() always resolves to at
   * least `{id}`, even when /extend knows nothing about the requested fields; treating
   * that as "the source answered" would shadow a following connector that has the real
   * record, and would create a nameless local copy from the id alone.
   *
   * @param {Object} record
   * @returns {boolean}
   */
  static hasRecordData(record) {
    if (!record || typeof record !== 'object') {
      return false;
    }
    return Object.keys(record).some(key => {
      if (key === 'id') {
        return false;
      }
      const value = record[key];
      if (Array.isArray(value)) {
        return value.length > 0;
      }
      return value !== undefined && value !== null && value !== '';
    });
  }

  /**
   * Copy the selected match into the local register (if the id is not already there), then
   * return whatever the register answers. The POSTed record is deliberately built from the
   * first nested connector that (a) owns this id and (b) has an actual record for it - and
   * is completed with the candidate's own label/provider, so a copy always has a name and
   * knows where it came from (see rapi:create-record and its @source attribute).
   *
   * @param {any} item
   * @returns {Promise}
   */
  async select(item) {
    let entry;
    for (const connector of this._connectors) {
      if (!connector.accepts(item.id)) {
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const record = await connector.getRecord(item.id).catch(() => null);
      if (Custom.hasRecordData(record)) {
        entry = record;
        break;
      }
    }
    if (!entry) {
      return Promise.resolve(item);
    }
    // The register's xml:id is the id the caller saw (usually prefixed); a connector's own
    // record may carry the stripped id instead, which must not become the local xml:id.
    const payload = { ...entry, id: item.id };
    if (!payload.name && item.label) {
      payload.name = item.label;
    }
    if (!payload.source && item.provider) {
      payload.source = item.provider;
    }
    return fetch(
      `${this._endpoint}/api/register/${this._register}/${encodeURIComponent(item.id)}`,
      {
        method: 'POST',
        mode: 'cors',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
    ).then(response => {
      if (response.ok) {
        return response.json();
      }
      return Promise.reject(Error(response.status.toString()));
    });
  }

  /**
   * Delegate to whichever wrapped sub-connector actually implements data-extension fetching (e.g.
   * a nested ReconciliationService).
   *
   * @param {string} id the id to fetch extended properties for
   * @param {string[]} propertyIds the property ids to fetch
   * @returns {Promise<Object.<string, *>>} promise resolving to a map of propertyId -> value
   */
  async fetchExtend(id, propertyIds) {
    for (const connector of this._connectors) {
      // An id from the local register (or from a different nested connector) must not be
      // sent to a prefixed connector: it would strip a prefix it does not have and ask the
      // remote service about a non-existent/wrong record.
      if (!connector.accepts(id)) {
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const result = await connector.fetchExtend(id, propertyIds).catch(() => ({}));
      if (result && Object.keys(result).length > 0) {
        return result;
      }
    }
    return {};
  }
}
