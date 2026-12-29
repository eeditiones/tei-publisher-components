import { fixture, expect, oneEvent } from '@open-wc/testing';
import { cleanup } from './util.js';
import { registry } from '../src/urls.js';
import { PbEvents } from '../src/pb-events.js';

import '../src/pb-search.js';

describe('pb-search parameter name', () => {
  afterEach(cleanup);

  it('submits query by default', async () => {
    const search = await fixture('<pb-search value="history"></pb-search>');

    expect(search._serializeForm()).to.deep.equal({ query: 'history' });
  });

  it('serializes a custom name with a Unicode search term', async () => {
    const search = await fixture('<pb-search name="q" value="日本語 & العربية"></pb-search>');

    expect(search._serializeForm()).to.deep.equal({ q: '日本語 & العربية' });
  });

  it('emits the custom parameter for searches and pagination', async () => {
    const search = await fixture(`
      <pb-search action="/search" name="q" value="日本語 & العربية" subscribe="search-name">
        <button slot="searchButton">Search</button>
      </pb-search>
    `);
    const submitted = oneEvent(search, 'pb-load');
    search.querySelector('button').click();

    expect((await submitted).detail.params).to.deep.equal({ q: '日本語 & العربية', start: 1 });

    const paginated = oneEvent(search, 'pb-load');
    PbEvents.emit('pb-paginate', 'search-name', { params: { start: 21 } });

    expect((await paginated).detail.params).to.deep.equal({ q: '日本語 & العربية', start: 21 });
  });

  for (const name of ['query', 'q']) {
    it(`restores ${name} from registry state and clears a missing search term`, async () => {
      const { subscribe } = registry;
      let restoreState;
      let search;
      try {
        registry.subscribe = (component, callback) => {
          restoreState = callback;
        };
        search = await fixture(`<pb-search name="${name}"></pb-search>`);
      } finally {
        registry.subscribe = subscribe;
      }

      const otherName = name === 'query' ? 'q' : 'query';
      restoreState({ [name]: 'العربية', [otherName]: 'another search', start: 21 });
      await search.updateComplete;

      expect(search.shadowRoot.getElementById('search').value).to.equal('العربية');
      expect(search.start).to.equal(21);

      restoreState({ [otherName]: 'another search' });
      await search.updateComplete;

      expect(search.shadowRoot.getElementById('search').value).to.equal('');
      expect(search.start).to.equal(1);
    });
  }

  it('continues to send autocomplete input as query', async () => {
    const search = await fixture('<pb-search name="q" value="日本語"></pb-search>');
    const loader = search.shadowRoot.getElementById('autocompleteLoader');
    let requestedParams;
    loader.generateRequest = () => {
      requestedParams = loader.params;
    };

    search.shadowRoot.getElementById('search').dispatchEvent(new KeyboardEvent('keyup'));

    expect(requestedParams).to.deep.equal({ query: '日本語' });
  });
});
