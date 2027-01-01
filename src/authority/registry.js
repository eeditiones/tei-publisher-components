/* eslint-disable class-methods-use-this */

/**
 * Default target=source field mapping used when a <pb-authority> does not configure its own
 * `fields` attribute and the page does not declare an entity identifier convention (see
 * Registry.setIdentity): reproduces the connector's previous, hardcoded behaviour of writing the
 * matched entry's id into a single "key" property. Kept as one shared constant so every
 * connector's default is guaranteed identical and stays in sync if the default ever changes.
 */
const DEFAULT_FIELDS = 'key=id';

/**
 * Turn a free-text value (e.g. a candidate's label/name) into a token safe to use as an XML
 * NMTOKEN-like id/attribute value.
 *
 * @param {string} value
 * @returns {string}
 */
export function slugify(value) {
  return String(value)
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Parses a `fields` config attribute value ("target=source,target=source,...") into an array of
 * { target, source } pairs. Falls back to DEFAULT_FIELDS when omitted/empty, so a <pb-authority>
 * with no `fields` attribute at all reproduces exactly today's single-field behaviour.
 *
 * @param {string} raw
 * @returns {{target: string, source: string}[]}
 */
export function parseFieldsConfig(raw) {
  const spec = raw && raw.trim() ? raw : DEFAULT_FIELDS;
  return spec
    .split(',')
    .map(pair => pair.trim())
    .filter(pair => pair.length > 0)
    .map(pair => {
      const [target, source] = pair.split('=').map(s => s.trim());
      return { target, source };
    })
    .filter(({ target, source }) => target && source);
}

/**
 * Abstract base class to be implemented by all connectors.
 */
export class Registry {
  constructor(configElem) {
    this._prefix = configElem.getAttribute('prefix');
    this._config = {
      name: configElem.getAttribute('name'),
      properties: {},
    };
    this._register = this._config.name;
    this._fields = parseFieldsConfig(configElem.getAttribute('fields'));
    // Only what this connector's own `fields` attribute declares, [] if it declares none - see
    // effectiveFields() for why the two have to be kept apart.
    this._declaredFields =
      configElem.getAttribute('fields') && configElem.getAttribute('fields').trim()
        ? this._fields
        : [];
    this._idAttribute = null;
    this._labelAttribute = null;
    this._connectorId = this.resolveConnectorId(configElem);
  }

  /**
   * The name a `fields` mapping writes when it asks for the reserved `connector` source - i.e.
   * where a match came from, as a short, machine-friendly token rather than the display-oriented
   * `provider` property ("GND", "Reconciliation (gnd)", ...).
   *
   * An explicit `source` attribute on the connector wins, then its `prefix` - which already names
   * the authority and is what its ids are prefixed with - and finally the connector type in lower
   * case, with a trailing "Service" dropped (`GND` -> `gnd`, `ReconciliationService` ->
   * `reconciliation`). `Custom` replaces that last fallback with `register_<name>`, see
   * custom.js: the entries it produces itself *are* that register.
   *
   * @param {Element} configElem the <pb-authority> element
   * @returns {string}
   */
  resolveConnectorId(configElem) {
    const declared = (configElem.getAttribute('source') || '').trim();
    if (declared) {
      return declared;
    }
    const prefix = (configElem.getAttribute('prefix') || '').trim();
    if (prefix) {
      return prefix;
    }
    const connector = (
      configElem.getAttribute('connector') ||
      configElem.getAttribute('name') ||
      ''
    ).trim();
    return connector.replace(/Service$/, '').toLowerCase();
  }

  get register() {
    return this._register;
  }

  /**
   * This connector's own name for the authority it queries, see resolveConnectorId. Used as the
   * value of the reserved `connector` source in a `fields` mapping.
   *
   * @returns {string}
   */
  get connectorId() {
    return this._connectorId;
  }

  /**
   * The mapping this connector declares itself, in declaration order, empty if it has no
   * `fields` attribute at all.
   *
   * @returns {{target: string, source: string}[]}
   */
  get declaredFields() {
    return this._declaredFields;
  }

  /**
   * Declare where the current page keeps an entity's id and, if it has one, its label. This is
   * what makes the `fields` mapping fall back to the page's convention: a connector that maps
   * only extra properties (e.g. `fields="link=link,thesaurus=extend:thesaurus"`) writes the id
   * and the label as well, into the attributes the page uses for them, without repeating the
   * convention in every connector - and without the mapping silently disagreeing with the one
   * the editor and the server module use.
   *
   * Leaving this unset (the default outside the annotation editor) preserves the previous
   * behaviour: `fields` is used exactly as written, and a connector without one writes the id
   * into "key" (see DEFAULT_FIELDS).
   *
   * @param {{key?: string, label?: string}} [identity] the attributes holding the id and the label
   */
  setIdentity({ key, label } = {}) {
    this._idAttribute = key && key.trim() ? key.trim() : null;
    this._labelAttribute = label && label.trim() ? label.trim() : null;
  }

  /**
   * The attribute this page uses for an entity's id, or null if it declares no convention (see
   * setIdentity). Used as the fallback target when a properties lookup fails entirely - writing
   * the id into a hardcoded "key" there would contradict a page which configured another one.
   *
   * @returns {string|null}
   */
  get idAttribute() {
    return this._idAttribute;
  }

  /**
   * The mapping actually used for a match: this connector's own declaration (declaredFields),
   * then anything the caller adds - `Custom` passes the *nested* connector's own declaration
   * here, so for a target both mention the more specific (nested) one wins, while targets only
   * the wrapper mentions still apply to every match it federates. Finally, if none of those say
   * where an entity's id and label go, the identity pair(s) derived from the page's declared
   * convention (see setIdentity) are appended - so a mapping may mention the identity, all of
   * it, or none of it.
   *
   * @param {{target: string, source: string}[]} [extra] lower-priority pairs appended to this
   *   connector's own
   * @returns {{target: string, source: string}[]}
   */
  effectiveFields(extra = []) {
    const fields = [...this._declaredFields, ...extra];
    if (!this._idAttribute) {
      // No identity convention declared: unchanged behaviour for any page outside the
      // annotation editor - an explicit mapping as written, the historical default otherwise.
      return fields.length > 0 ? fields : parseFieldsConfig(null);
    }
    if (!fields.some(field => field.source === 'id')) {
      fields.push({ target: this._idAttribute, source: 'id' });
    }
    if (this._labelAttribute && !fields.some(field => field.source === 'label')) {
      fields.push({ target: this._labelAttribute, source: 'label' });
    }
    return fields;
  }

  /**
   * Return a descriptive name for the registry
   *
   * @returns {String} registry name
   */
  get name() {
    return this._register;
  }

  set name(name) {
    this._register = name;
  }

  get editable() {
    return false;
  }

  /**
   * True if `id` belongs to this connector, i.e. is one this connector itself could have
   * produced. A connector without a `prefix` accepts any id; a prefixed one accepts only
   * ids of the exact shape `${prefix}-…` it hands out from its own query().
   *
   * This exists because a match's id may come from a *different* source than the connector
   * being asked - `Custom` federates over the local register and several nested connectors,
   * and `Custom.select()`/`fetchExtend()`/`info()` try them in turn. Without this check a
   * GeoNames connector would happily be asked about a local id like `kbga-places-233` and
   * (after blind prefix stripping) fetch `geonameId=-places-233`, silently producing
   * garbage such as `link: https://www.geonames.org/undefined`.
   *
   * @param {string} id
   * @returns {boolean}
   */
  accepts(id) {
    if (!this._prefix) {
      return true;
    }
    return typeof id === 'string' && id.startsWith(`${this._prefix}-`);
  }

  /**
   * Remove this connector's prefix from `id`, leaving ids that do not carry it untouched.
   * See accepts() - ids from other connectors/local register entries must pass through
   * unchanged rather than being chopped at a fixed offset.
   *
   * @param {string} id
   * @returns {string}
   */
  stripPrefix(id) {
    if (!this._prefix || !this.accepts(id)) {
      return id;
    }
    return id.substring(this._prefix.length + 1);
  }

  /**
   * Query the authority and return a RegistryResult.
   *
   * @param {String} key the search string
   */
  query(key) {
    throw new Error('Method query not implemented');
  }

  /**
   * Retrieve information about a registry entry and display it
   * using the given container.
   *
   * @param {String} id the id to look up
   * @param {HTMLElement} container reference to an element which should be used as container for displaying the information
   * @returns {Promise} a promise
   */
  info(id, container) {
    container.innerHTML = 'not implemented';
    return Promise.resolve();
  }

  /**
   * Return an XML fragment for the specified item to be inserted
   * into the document.
   *
   * @param item the item to output
   */
  async select(item) {
    /* do nothing by default */
    return Promise.resolve(item);
  }

  /**
   * Retrieve a raw JSON record for the given key as returned by the endpoint.
   *
   * @param {string} key the key to look up
   * @returns {Promise<any>} promise resolving to the JSON record returned by the endpoint
   */
  async getRecord(key) {
    return Promise.reject();
  }

  /**
   * Fetch additional property values for a single matched entry beyond what `query()` already
   * returned (e.g. a reconciliation service's data-extension endpoint). Connectors that have no
   * such capability simply return an empty object so that a respective (mistaken) field config
   * is silently omitted.
   *
   * @param {string} id the id to fetch extended properties for
   * @param {string[]} propertyIds the property ids to fetch
   * @returns {Promise<Object.<string, *>>} promise resolving to a map of propertyId -> value
   */
  async fetchExtend(id, propertyIds) {
    return {};
  }

  /**
   * Build the `properties` map to attach to a selected match, per this connector's `fields`
   * config (see parseFieldsConfig and effectiveFields). A source of `id`/`label`/`type`/`score`
   * is read directly off the candidate `item` (as returned by this connector's own `query()`);
   * a source of `extend:propId` is fetched via one batched `fetchExtend()` call. The reserved
   * source `connector` does not read the item at all: it resolves to this connector's own name
   * (see connectorId), which is how a mapping can record *where* a match came from - e.g.
   * `source=connector` writes `@source="gnd"`, `@source="tp-reconc"` or `@source="register_person"`
   * for an entry from the local "person" register, depending on which authority answered. Any
   * other source is simply an item property,
   * so `provider` (the display name the connectors set for their own UI badge) remains usable.
   *
   * Only the `label` source is slug-escaped (see `slugify`) - `id`/`type`/`score`/extend-sourced
   * values are used as-is, since they are typically already-safe tokens or, for extend properties,
   * may be URIs that slugifying would corrupt. A mapping whose source has no value on this
   * particular item (e.g. an unset `extend:` property) is silently omitted, not written as an
   * empty string.
   *
   * @param {Object} item one result item as returned by this connector's query()
   * @param {{target: string, source: string}[]} [extraFields] lower-priority pairs appended to
   *   this connector's own mapping (see effectiveFields); used by Custom to apply a nested
   *   connector's own `fields` to matches that connector produced
   * @returns {Promise<Object.<string, string>>} promise resolving to the properties map
   */
  async buildProperties(item, extraFields = []) {
    return this.resolveProperties(item, this.effectiveFields(extraFields), this._connectorId);
  }

  /**
   * Resolve an already merged field list against a candidate item. Extracted from
   * buildProperties() so `Custom` can apply a nested connector's declaration *and* that
   * connector's own provenance (see connectorId) in one step - the reserved `connector` source
   * must name the authority which produced this match, not the wrapper around it.
   *
   * @param {Object} item one result item
   * @param {{target: string, source: string}[]} fields the merged mapping to apply
   * @param {string} connectorId the value the reserved `connector` source resolves to
   * @returns {Promise<Object.<string, string>>} promise resolving to the properties map
   */
  async resolveProperties(item, fields, connectorId) {
    const extendSources = [
      ...new Set(
        fields
          .map(({ source }) => source)
          .filter(source => source.startsWith('extend:'))
          .map(source => source.slice('extend:'.length)),
      ),
    ];
    const extended =
      extendSources.length > 0
        ? await this.fetchExtend(item.id, extendSources).catch(() => ({}))
        : {};

    const properties = {};
    fields.forEach(({ target, source }) => {
      let value;
      if (source === 'connector') {
        value = connectorId;
      } else if (source.startsWith('extend:')) {
        value = extended[source.slice('extend:'.length)];
      } else {
        value = item[source];
      }
      if (value === undefined || value === null || value === '') {
        return;
      }
      properties[target] = source === 'label' ? slugify(value) : value;
    });
    return properties;
  }
}
