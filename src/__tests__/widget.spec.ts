/**
 * Unit tests for the trash panel widget, with the server replaced by a mock.
 */

import { ServerConnection } from '@jupyterlab/services';
import { PageConfig } from '@jupyterlab/coreutils';
import { MessageLoop } from '@lumino/messaging';
import {
  showDialog,
  showErrorMessage,
  Notification
} from '@jupyterlab/apputils';
import { requestAPI } from '../request';
import { TrashWidget } from '../widget';

jest.mock('../request', () => ({ requestAPI: jest.fn() }));

jest.mock('@jupyterlab/apputils', () => ({
  showDialog: jest.fn(),
  showErrorMessage: jest.fn(),
  Notification: { emit: jest.fn(), dismiss: jest.fn() },
  Dialog: { cancelButton: jest.fn(), warnButton: jest.fn() }
}));

jest.mock('../icon', () => {
  const icon = (name: string) => ({
    element: ({ container }: { container: HTMLElement }) => {
      const svg = document.createElement('svg');
      svg.dataset.icon = name;
      container.appendChild(svg);
      return container;
    }
  });
  return {
    trashIcon: icon('trash'),
    folderIcon: icon('folder'),
    fileIcon: icon('file'),
    refreshIcon: icon('refresh')
  };
});

// The filter glyphs come from ui-components; its root index pulls in the
// React form components, whose ESM dependencies jest does not transform.
jest.mock('@jupyterlab/ui-components', () => {
  const icon = (name: string) => ({
    element: ({ container }: { container: HTMLElement }) => {
      const svg = document.createElement('svg');
      svg.dataset.icon = name;
      container.appendChild(svg);
      return container;
    }
  });
  return { closeIcon: icon('close'), filterIcon: icon('filter') };
});

const request = requestAPI as jest.Mock;
const settings = {} as ServerConnection.ISettings;

interface IRow {
  name: string;
  trash_path: string;
  is_dir?: boolean;
  is_symlink?: boolean;
  size?: number;
  deletion_date?: string;
}

/** Build a `list` response the way the server shapes it. */
function listOf(rows: IRow[], totalSize = '0 B') {
  return {
    items: rows.map(row => ({
      original_path: `/home/user/${row.trash_path}`,
      deletion_date: '2024-01-14T09:00:00',
      size: 0,
      size_formatted: '0 B',
      is_dir: false,
      is_symlink: false,
      ...row
    })),
    total_size: 0,
    total_size_formatted: totalSize,
    item_count: rows.length
  };
}

const file = (name: string, folder = ''): IRow => ({
  name,
  trash_path: folder ? `${folder}/${name}` : name
});

const folder = (name: string, parent = ''): IRow => ({
  ...file(name, parent),
  is_dir: true
});

/** A promise that the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The error `requestAPI` throws for a response with this HTTP status. */
function httpError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status } });
}

type Route = unknown | (() => Promise<unknown>);

/**
 * Answer each end point from a table; an end point outside it fails the test.
 * The source list defaults to empty, so a test that does not care about the
 * extra sections still loads.
 */
function serve(routes: Record<string, Route>): Record<string, Route> {
  request.mockImplementation((endPoint: string) => {
    if (endPoint === 'sources' && !(endPoint in routes)) {
      return Promise.resolve([]);
    }
    if (!(endPoint in routes)) {
      return Promise.reject(new Error(`unexpected request: ${endPoint}`));
    }
    const route = routes[endPoint];
    return typeof route === 'function' ? route() : Promise.resolve(route);
  });
  return routes;
}

/** End points requested so far, oldest first, without the source list. */
function requested(): string[] {
  return request.mock.calls
    .map(call => call[0])
    .filter(endPoint => endPoint !== 'sources');
}

/** Let pending requests run out. */
async function settle(): Promise<void> {
  await jest.advanceTimersByTimeAsync(600);
}

/** Build a widget and run its first load. */
async function open(routes: Record<string, Route>): Promise<TrashWidget> {
  serve(routes);
  const widget = new TrashWidget(settings);
  void widget.refresh();
  await settle();
  return widget;
}

/** Run the first load, then attach the widget, so `focus()` works. */
async function openAttached(
  routes: Record<string, Route>
): Promise<TrashWidget> {
  const widget = await open(routes);
  document.body.appendChild(widget.node);
  return widget;
}

const find = <T extends HTMLElement = HTMLElement>(
  widget: TrashWidget,
  selector: string
): T => widget.node.querySelector<T>(selector)!;

const rows = (widget: TrashWidget): HTMLElement[] =>
  Array.from(widget.node.querySelectorAll<HTMLElement>('.jp-TrashPanel-item'));

const rowNames = (widget: TrashWidget): string[] =>
  rows(widget).map(
    row => row.querySelector('.jp-TrashPanel-item-name')!.textContent!
  );

const refreshButton = (widget: TrashWidget) =>
  find<HTMLButtonElement>(widget, 'button[title="Refresh"]');

const emptyButton = (widget: TrashWidget) =>
  find<HTMLButtonElement>(widget, 'button[title="Empty Trash"]');

const veil = (widget: TrashWidget) => find(widget, '.jp-TrashPanel-loading');

const summary = (widget: TrashWidget) => find(widget, '.jp-TrashPanel-summary');

const breadcrumb = (widget: TrashWidget) =>
  find(widget, '.jp-TrashPanel-breadcrumb');

const crumbs = (widget: TrashWidget): HTMLElement[] =>
  Array.from(
    breadcrumb(widget).querySelectorAll<HTMLElement>('.jp-TrashPanel-crumb')
  );

const selectedNames = (widget: TrashWidget): string[] =>
  Array.from(widget.node.querySelectorAll('.jp-mod-selected')).map(
    row => row.querySelector('.jp-TrashPanel-item-name')!.textContent!
  );

function doubleClick(element: HTMLElement): void {
  element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
}

function click(element: HTMLElement, modifiers: MouseEventInit = {}): void {
  element.dispatchEvent(
    new MouseEvent('click', { bubbles: true, ...modifiers })
  );
}

function press(
  element: HTMLElement,
  key: string,
  modifiers: KeyboardEventInit = {}
): void {
  element.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, ...modifiers })
  );
}

/** Install a static `prefers-reduced-motion` query on the window. */
function mockReducedMotion(matches: boolean): void {
  window.matchMedia = jest.fn(() => ({
    matches
  })) as unknown as typeof window.matchMedia;
}

const listBox = (widget: TrashWidget) =>
  find<HTMLElement>(widget, '.jp-TrashPanel-list');

const activeRow = (widget: TrashWidget): HTMLElement | null =>
  widget.node.querySelector<HTMLElement>('.jp-TrashPanel-item.jp-mod-active');

const activeName = (widget: TrashWidget): string | undefined =>
  activeRow(widget)?.querySelector('.jp-TrashPanel-item-name')?.textContent ??
  undefined;

/** A trash that holds folder `a` with a file and the folder `b` inside. */
const nestedRoutes = (): Record<string, Route> => ({
  list: listOf([folder('a'), file('top.txt')]),
  'list?path=a': listOf([folder('b', 'a'), file('one.txt', 'a')], '18 B'),
  'list?path=a%2Fb': listOf([file('deep.txt', 'a/b')])
});

/** Open the nested trash and enter folder `a`. */
async function openInsideA(): Promise<TrashWidget> {
  const widget = await open(nestedRoutes());
  doubleClick(rows(widget)[rowNames(widget).indexOf('a')]);
  await settle();
  return widget;
}

const COLLAPSED_KEY =
  '@stellarshenson/jupyterlab-trash-mgmt-extension:panel:collapsed';

const SHOW_VOLUMES_KEY =
  '@stellarshenson/jupyterlab-trash-mgmt-extension:panel:show-volumes';

/** Turn Show Volumes on before the widget is built, as a saved choice does. */
function showVolumesOn(): void {
  window.localStorage.setItem(SHOW_VOLUMES_KEY, 'true');
}

interface ISource {
  id: string;
  label: string;
  item_count: number;
  total_size: string;
  total_bytes: number;
  error: string;
  location: string;
}

/** Build a `sources` response entry the way the server shapes it. */
function sourceOf(
  id: string,
  itemCount = 0,
  totalSize = '0 B',
  error = ''
): ISource {
  const label =
    id === 'xdg'
      ? 'Trash'
      : id === 'cache'
        ? '/home/cache'
        : id.startsWith('location:')
          ? id.slice('location:'.length).replace(/\/\.Trash-\d+$/, '')
          : `/home/${id.slice('home:'.length)}`;
  const location =
    id === 'xdg'
      ? '/home/lab/.local/share/Trash'
      : id === 'cache'
        ? '/home/cache'
        : id.startsWith('location:')
          ? id.slice('location:'.length)
          : `/home/${id.slice('home:'.length)}/.local/share/Trash`;
  return {
    id,
    label,
    item_count: itemCount,
    total_size: totalSize,
    total_bytes: 0,
    error,
    location
  };
}

/** The xdg trash plus two extra sources, each with its own listing. */
function sourcedRoutes(): Record<string, Route> {
  return {
    sources: [
      sourceOf('xdg', 1, '5 B'),
      sourceOf('cache', 12, '40 MB'),
      sourceOf('home:alice', 1, '2 KB')
    ],
    list: listOf([file('one.txt')], '5 B'),
    'list?source=cache': listOf([file('cache.bin')], '40 MB'),
    'list?source=home%3Aalice': listOf([file('alice.txt')], '2 KB')
  };
}

const sections = (widget: TrashWidget): HTMLElement[] =>
  Array.from(
    widget.node.querySelectorAll<HTMLElement>('.jp-TrashPanel-section')
  );

const sectionOf = (widget: TrashWidget, id: string): HTMLElement =>
  find(widget, `.jp-TrashPanel-section[data-source="${id}"]`);

const sectionHeader = (widget: TrashWidget, id: string) =>
  sectionOf(widget, id).querySelector<HTMLButtonElement>(
    '.jp-TrashPanel-sectionHeader'
  )!;

const sectionLabel = (widget: TrashWidget, id: string) =>
  sectionOf(widget, id).querySelector<HTMLElement>(
    '.jp-TrashPanel-sectionLabel'
  )!;

const sectionList = (widget: TrashWidget, id: string) =>
  sectionOf(widget, id).querySelector<HTMLElement>(
    '.jp-TrashPanel-sectionList'
  )!;

const sectionRows = (widget: TrashWidget, id: string): HTMLElement[] =>
  Array.from(
    sectionOf(widget, id).querySelectorAll<HTMLElement>(
      '.jp-TrashPanel-sectionRow'
    )
  );

const column = (widget: TrashWidget): HTMLElement =>
  find(widget, '.jp-TrashPanel-sections');

const sectionEntries = (widget: TrashWidget, id: string): HTMLElement =>
  sectionOf(widget, id).querySelector<HTMLElement>(
    '.jp-TrashPanel-sectionEntries'
  )!;

const homeEntries = (widget: TrashWidget): HTMLElement =>
  sectionEntries(widget, 'xdg');

const homeChrome = (widget: TrashWidget): HTMLElement =>
  find(widget, '.jp-TrashPanel-homeChrome');

/** Open a folded band with a click on its fold toggle. */
const openBand = (widget: TrashWidget, id: string): void => {
  click(sectionHeader(widget, id));
};

/** Stub measured heights, which jsdom does not compute. */
function measure(
  element: HTMLElement,
  values: Partial<
    Record<'offsetHeight' | 'scrollHeight' | 'clientHeight', number>
  >
): void {
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(element, name, {
      configurable: true,
      get: () => value
    });
  }
}

/** Give an element a settable scroll position and a content height. */
function scrollAt(
  element: HTMLElement,
  top: number,
  scrollHeight: number
): void {
  let value = top;
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => value,
    set: (next: number) => {
      value = next;
    }
  });
  measure(element, { scrollHeight });
}

/** Send a wheel notch over the panel, outside the open entries box. */
function wheel(
  widget: TrashWidget,
  deltaY: number,
  target?: HTMLElement
): WheelEvent {
  const event = new WheelEvent('wheel', {
    deltaY,
    bubbles: true,
    cancelable: true
  });
  (target ?? summary(widget)).dispatchEvent(event);
  return event;
}

beforeEach(() => {
  jest.useFakeTimers();
  request.mockReset();
  (showErrorMessage as jest.Mock).mockReset();
  (showDialog as jest.Mock).mockReset();
  (Notification.emit as jest.Mock).mockReset();
  (Notification.emit as jest.Mock).mockReturnValue('notice-1');
  window.localStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  document.body.innerHTML = '';
  delete (window as any).matchMedia;
});

describe('header', () => {
  it('shows the title; the stylesheet upper-cases it', async () => {
    const widget = await open({ list: listOf([]) });
    expect(find(widget, '.jp-TrashPanel-title').textContent).toBe(
      'Trash Management'
    );
  });

  it('has refresh as its last icon', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    const header = find(widget, '.jp-TrashPanel-header');
    expect(header.lastElementChild).toBe(refreshButton(widget));
  });

  it('puts Empty Trash directly left of refresh', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    expect(refreshButton(widget).previousElementSibling).toBe(
      emptyButton(widget)
    );
    expect(emptyButton(widget).hidden).toBe(false);
    expect(emptyButton(widget).disabled).toBe(false);
  });

  it('disables Empty Trash while the trash holds no item, keeping it and its tooltip', async () => {
    const widget = await open({ list: listOf([]) });
    expect(emptyButton(widget).hidden).toBe(false);
    expect(emptyButton(widget).disabled).toBe(true);
    expect(emptyButton(widget).title).toBe('Empty Trash');
  });

  it('keeps Empty Trash inside an empty folder', async () => {
    const widget = await open({
      list: listOf([folder('a')]),
      'list?path=a': listOf([])
    });
    doubleClick(rows(widget)[0]);
    await settle();
    expect(emptyButton(widget).disabled).toBe(false);
  });

  it('keeps the same buttons across loads', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    const before = refreshButton(widget);
    void widget.refresh();
    await settle();
    expect(refreshButton(widget)).toBe(before);
  });
});

describe('filter', () => {
  const filterButton = (widget: TrashWidget) =>
    find<HTMLButtonElement>(widget, 'button[title="Filter trash"]');

  const filterWrap = (widget: TrashWidget) =>
    find<HTMLDivElement>(widget, '.jp-TrashPanel-filterWrap');

  const filterInput = (widget: TrashWidget) =>
    find<HTMLInputElement>(widget, '.jp-TrashPanel-filterInput');

  const filterClear = (widget: TrashWidget) =>
    find<HTMLButtonElement>(widget, '.jp-TrashPanel-filterClear');

  /** Set the field's text and fire the event a keystroke fires. */
  function type(widget: TrashWidget, text: string): void {
    const input = filterInput(widget);
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('narrows the rows to the name match, ignoring case, and clearing restores every row', async () => {
    const widget = await open({
      list: listOf([file('alpha.txt'), file('beta.txt'), folder('folder-a')])
    });
    expect(filterWrap(widget).hidden).toBe(true);
    click(filterButton(widget));
    expect(filterWrap(widget).hidden).toBe(false);
    expect(filterButton(widget).getAttribute('aria-pressed')).toBe('true');
    expect(filterClear(widget).hidden).toBe(true);

    type(widget, 'ALP');
    expect(rowNames(widget)).toEqual(['alpha.txt']);
    expect(filterClear(widget).hidden).toBe(false);

    click(filterClear(widget));
    expect(rowNames(widget)).toEqual(['alpha.txt', 'beta.txt', 'folder-a']);
    expect(filterClear(widget).hidden).toBe(true);
    expect(filterInput(widget).value).toBe('');
  });

  it('drops a selected row the query hides, so Restore leaves it alone', async () => {
    const widget = await open({
      list: listOf([file('alpha.txt'), file('beta.txt')]),
      restore: { success: true }
    });
    click(rows(widget)[0]);
    click(rows(widget)[1], { ctrlKey: true });
    click(filterButton(widget));
    type(widget, 'alp');

    expect((widget as any)._commands.label('trash:restore')).toBe('Restore');

    void (widget as any)._commands.execute('trash:restore');
    await settle();

    const bodies = request.mock.calls
      .filter(call => call[0] === 'restore')
      .map(call => JSON.parse(call[2].body).trash_path);
    expect(bodies).toEqual(['alpha.txt']);
  });

  it('matches the original path as well as the name', async () => {
    const widget = await open({
      list: listOf([file('alpha.txt'), file('notes.txt', 'docs')])
    });
    click(filterButton(widget));
    type(widget, 'docs');
    expect(rowNames(widget)).toEqual(['notes.txt']);
  });

  it('leaves no rows when nothing matches, and does not claim the trash is empty', async () => {
    const widget = await open({
      list: listOf([file('alpha.txt'), file('beta.txt')])
    });
    click(filterButton(widget));
    type(widget, 'zzz');
    expect(rowNames(widget)).toEqual([]);
    // The line follows the unfiltered count, so it stays hidden here
    expect(find(widget, '.jp-TrashPanel-empty').style.display).toBe('none');
    expect(summary(widget).textContent).toBe('2 items · 0 B');
  });

  it('hiding the box clears the query and restores every row', async () => {
    const widget = await open({
      list: listOf([file('alpha.txt'), file('beta.txt'), folder('folder-a')])
    });
    click(filterButton(widget));
    type(widget, 'alp');
    expect(rowNames(widget)).toEqual(['alpha.txt']);

    click(filterButton(widget));
    expect(filterWrap(widget).hidden).toBe(true);
    expect(filterButton(widget).getAttribute('aria-pressed')).toBe('false');
    expect(filterInput(widget).value).toBe('');
    expect(rowNames(widget)).toEqual(['alpha.txt', 'beta.txt', 'folder-a']);
  });

  it('hands the focus to the filter button when the box is hidden', async () => {
    const widget = await openAttached({
      list: listOf([file('alpha.txt')])
    });
    click(filterButton(widget));
    expect(document.activeElement).toBe(filterInput(widget));

    click(filterButton(widget));
    expect(filterWrap(widget).hidden).toBe(true);
    expect(document.activeElement).toBe(filterButton(widget));
  });

  it('keeps the caret in the field while every keystroke re-renders the list', async () => {
    const widget = await openAttached({
      list: listOf([file('alpha.txt'), file('beta.txt')])
    });
    click(filterButton(widget));
    expect(document.activeElement).toBe(filterInput(widget));
    type(widget, 'alp');
    expect(document.activeElement).toBe(filterInput(widget));
    expect(rowNames(widget)).toEqual(['alpha.txt']);
  });

  it('narrows every section band too', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    click(filterButton(widget));
    openBand(widget, 'home:alice');
    type(widget, 'alice');
    // Only alice.txt carries the text; one.txt and cache.bin do not
    expect(rowNames(widget)).toEqual([]);
    expect(sectionRows(widget, 'home:alice')).toHaveLength(1);
    openBand(widget, 'cache');
    expect(sectionRows(widget, 'cache')).toHaveLength(0);

    type(widget, '');
    expect(rowNames(widget)).toEqual(['one.txt']);
    expect(sectionRows(widget, 'cache')).toHaveLength(1);
    openBand(widget, 'home:alice');
    expect(sectionRows(widget, 'home:alice')).toHaveLength(1);
  });
});

describe('summary bar', () => {
  it('shows count and size of the listed location', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => file(`f${i}.txt`));
    const widget = await open({ list: listOf(twelve, '4.5 MB') });
    expect(summary(widget).textContent).toBe('12 items · 4.5 MB');
  });

  it('uses the singular for one item', async () => {
    const widget = await open({ list: listOf([file('one.txt')], '5 B') });
    expect(summary(widget).textContent).toBe('1 item · 5 B');
  });

  it('reads zero for an empty trash', async () => {
    const widget = await open({ list: listOf([]) });
    expect(summary(widget).textContent).toBe('0 items · 0 B');
  });

  it('has no caret and does nothing on click', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    const calls = request.mock.calls.length;
    expect(
      summary(widget).querySelector('.jp-TrashPanel-sortArrow')
    ).toBeNull();
    click(summary(widget));
    await settle();
    expect(rowNames(widget)).toEqual(['one.txt']);
    expect(request.mock.calls).toHaveLength(calls);
  });

  it('describes the folder in view', async () => {
    const widget = await openInsideA();
    expect(summary(widget).textContent).toBe('2 items · 18 B');
  });
});

describe('sort headers', () => {
  const header = (widget: TrashWidget, column: string) =>
    find<HTMLElement>(
      widget,
      `.jp-TrashPanel-columnHeader .jp-TrashPanel-col-${column}`
    );

  it('makes each header a button', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    expect(
      [
        header(widget, 'name'),
        header(widget, 'modified'),
        header(widget, 'size')
      ].map(element => element.tagName)
    ).toEqual(['BUTTON', 'BUTTON', 'BUTTON']);
  });

  it('names the column and its sort state', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    expect(header(widget, 'name').getAttribute('aria-label')).toBe(
      'Name, not sorted'
    );
    expect(header(widget, 'modified').getAttribute('aria-label')).toBe(
      'Deleted, sorted descending'
    );
    expect(header(widget, 'size').getAttribute('aria-label')).toBe(
      'Size, not sorted'
    );

    click(header(widget, 'name'));
    expect(header(widget, 'name').getAttribute('aria-label')).toBe(
      'Name, sorted ascending'
    );
    click(header(widget, 'name'));
    expect(header(widget, 'name').getAttribute('aria-label')).toBe(
      'Name, sorted descending'
    );
  });

  it('still sorts on a click', async () => {
    const widget = await open({
      list: listOf([file('b.txt'), file('a.txt')])
    });
    click(header(widget, 'name'));
    expect(rowNames(widget)).toEqual(['a.txt', 'b.txt']);
    click(header(widget, 'name'));
    expect(rowNames(widget)).toEqual(['b.txt', 'a.txt']);
  });
});

describe('reduced motion', () => {
  /** The panel holds no chip, no toggle and no override class. */
  function expectNoMotionControl(widget: TrashWidget): void {
    expect(widget.node.querySelector('.jp-TrashPanel-motionChip')).toBeNull();
    expect(widget.node.querySelector('.jp-TrashPanel-forceMotion')).toBeNull();
    expect(widget.node.classList).not.toContain('jp-mod-force-motion');
  }

  it('renders no motion control under a reduce preference', async () => {
    mockReducedMotion(true);
    const widget = await open({ list: listOf([]) });
    expectNoMotionControl(widget);
  });

  it('renders no motion control without a reduce preference', async () => {
    mockReducedMotion(false);
    const widget = await open({ list: listOf([]) });
    expectNoMotionControl(widget);
  });
});

describe('refresh icon', () => {
  it('stays static after the initial load and over 500 ms', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    expect(rowNames(widget)).toEqual(['one.txt']);
    expect(refreshButton(widget).classList).not.toContain('jp-mod-spinning');

    await jest.advanceTimersByTimeAsync(2000);
    expect(refreshButton(widget).classList).not.toContain('jp-mod-spinning');
  });

  it('stays static through a clicked refresh', async () => {
    const widget = await open({ list: listOf([]) });
    const slow = deferred<unknown>();
    serve({ list: () => slow.promise });

    refreshButton(widget).click();
    await jest.advanceTimersByTimeAsync(2000);
    expect(refreshButton(widget).classList).not.toContain('jp-mod-spinning');
    expect(refreshButton(widget).getAttribute('aria-busy')).toBe('true');
    expect(refreshButton(widget).classList).toContain('jp-mod-busy');

    slow.resolve(listOf([file('one.txt')]));
    await settle();
    expect(refreshButton(widget).classList).not.toContain('jp-mod-spinning');
    expect(refreshButton(widget).getAttribute('aria-busy')).toBe('false');
    expect(refreshButton(widget).classList).not.toContain('jp-mod-busy');
    expect(rowNames(widget)).toEqual(['one.txt']);
  });

  it('clears the busy mark when a warm refresh never returns', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    let answered = false;
    const hung = deferred<unknown>();
    hung.promise.then(() => (answered = true));
    serve({ list: () => hung.promise });

    refreshButton(widget).click();
    await jest.advanceTimersByTimeAsync(100);
    expect(refreshButton(widget).getAttribute('aria-busy')).toBe('true');

    await jest.advanceTimersByTimeAsync(121000);
    expect(refreshButton(widget).getAttribute('aria-busy')).toBe('false');
    expect(refreshButton(widget).classList).not.toContain('jp-mod-busy');
    // The mark timed out visually; the request itself is still pending
    expect(answered).toBe(false);
    expect(requested()).toHaveLength(2);
  });

  it('clears the busy mark after a stale refresh and a second one', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    const hung = deferred<unknown>();
    serve({ list: () => hung.promise });

    refreshButton(widget).click();
    await jest.advanceTimersByTimeAsync(100);
    expect(refreshButton(widget).getAttribute('aria-busy')).toBe('true');

    // The stale timer clears the mark while the request is still pending
    await jest.advanceTimersByTimeAsync(121000);
    expect(refreshButton(widget).getAttribute('aria-busy')).toBe('false');

    // The late answer must not drive the counter below zero
    hung.resolve(listOf([file('one.txt')]));
    await settle();

    serve({ list: listOf([file('one.txt')]) });
    refreshButton(widget).click();
    await settle();

    expect(refreshButton(widget).getAttribute('aria-busy')).toBe('false');
    expect(refreshButton(widget).classList).not.toContain('jp-mod-busy');
  });
});

describe('loading veil', () => {
  it('announces the load to assistive technology', async () => {
    const widget = await open({ list: listOf([]) });
    expect(veil(widget).getAttribute('role')).toBe('status');
    expect(veil(widget).getAttribute('aria-label')).toBeTruthy();
  });

  it('marks the list busy while a load is pending', async () => {
    const slow = deferred<unknown>();
    serve({ list: () => slow.promise });
    const widget = new TrashWidget(settings);
    void widget.refresh();
    await jest.advanceTimersByTimeAsync(100);
    expect(listBox(widget).getAttribute('aria-busy')).toBe('true');

    slow.resolve(listOf([]));
    await settle();
    expect(listBox(widget).getAttribute('aria-busy')).toBe('false');
  });

  it('covers the panel on the first open until the first load ends', async () => {
    const first = deferred<unknown>();
    serve({ list: () => first.promise });
    const widget = new TrashWidget(settings);
    expect(veil(widget).hidden).toBe(false);

    void widget.refresh();
    await jest.advanceTimersByTimeAsync(2000);
    expect(veil(widget).hidden).toBe(false);

    first.resolve(listOf([]));
    await settle();
    expect(veil(widget).hidden).toBe(true);
  });

  it('comes down when a hung first load is bypassed by the background refresh', async () => {
    const hung = deferred<unknown>();
    serve({ list: () => hung.promise });
    const widget = new TrashWidget(settings);
    void widget.refresh();
    await jest.advanceTimersByTimeAsync(100);
    expect(veil(widget).hidden).toBe(false);

    // The first load hangs past the stale threshold, so the background
    // refresh chases it and renders rows under the raised veil
    await jest.advanceTimersByTimeAsync(121000);
    serve({ list: listOf([file('fresh.txt')]) });
    await (widget as any)._refreshInBackground();
    await settle();

    expect(requested()).toEqual(['list', 'list']);
    expect(rowNames(widget)).toEqual(['fresh.txt']);
    expect(veil(widget).hidden).toBe(true);
  });

  it('stays down on a refresh click after the first load', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    const slow = deferred<unknown>();
    serve({ list: () => slow.promise });

    refreshButton(widget).click();
    await jest.advanceTimersByTimeAsync(100);
    expect(veil(widget).hidden).toBe(true);
    expect(refreshButton(widget).classList).not.toContain('jp-mod-spinning');
    expect(rowNames(widget)).toEqual(['one.txt']);

    slow.resolve(listOf([file('one.txt')]));
    await settle();
  });

  it('covers the panel while a restore runs', async () => {
    const routes = serve({ list: listOf([file('one.txt')]) });
    const widget = new TrashWidget(settings);
    void widget.refresh();
    await settle();
    const restore = deferred<unknown>();
    routes.restore = () => restore.promise;

    click(rows(widget)[0]);
    void (widget as any)._commands.execute('trash:restore');
    await jest.advanceTimersByTimeAsync(100);
    expect(veil(widget).hidden).toBe(false);

    restore.resolve({ success: true });
    await settle();
    expect(veil(widget).hidden).toBe(true);
  });

  it('stays down during the background refresh', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    const slow = deferred<unknown>();
    serve({ list: () => slow.promise });

    void (widget as any)._refreshInBackground();
    await jest.advanceTimersByTimeAsync(100);
    expect(veil(widget).hidden).toBe(true);
    expect(refreshButton(widget).classList).not.toContain('jp-mod-spinning');

    slow.resolve(listOf([file('two.txt')]));
    await settle();
    expect(rowNames(widget)).toEqual(['two.txt']);
  });

  it('comes down and reports the error when the first load fails', async () => {
    serve({ list: () => Promise.reject(httpError(500)) });
    const widget = new TrashWidget(settings);
    void widget.refresh();
    await settle();

    expect(veil(widget).hidden).toBe(true);
    expect(refreshButton(widget).classList).not.toContain('jp-mod-spinning');
    expect(showErrorMessage).toHaveBeenCalledWith(
      'Trash Error',
      'Failed to load trash contents'
    );
  });
});

describe('folder navigation', () => {
  it('lists the children of a folder on double-click', async () => {
    const widget = await openInsideA();
    expect(requested()).toEqual(['list', 'list?path=a']);
    expect(rowNames(widget).sort()).toEqual(['b', 'one.txt']);
  });

  it('enters a folder inside a folder', async () => {
    const widget = await openInsideA();
    doubleClick(rows(widget)[rowNames(widget).indexOf('b')]);
    await settle();
    expect(requested()).toEqual(['list', 'list?path=a', 'list?path=a%2Fb']);
    expect(rowNames(widget)).toEqual(['deep.txt']);
  });

  it('encodes a folder name for the query string', async () => {
    const odd = '100% a&b #1';
    const widget = await open({
      list: listOf([folder(odd)]),
      [`list?path=${encodeURIComponent(odd)}`]: listOf([])
    });
    doubleClick(rows(widget)[0]);
    await settle();
    expect(requested()[1]).toBe('list?path=100%25%20a%26b%20%231');
    expect(crumbs(widget).map(crumb => crumb.textContent)).toEqual([
      'Trash',
      odd
    ]);
  });

  it('does nothing on a double-click of a file', async () => {
    const widget = await open(nestedRoutes());
    doubleClick(rows(widget)[rowNames(widget).indexOf('top.txt')]);
    await settle();
    expect(requested()).toEqual(['list']);
  });

  it('does not enter a symlink to a folder', async () => {
    const widget = await open({
      list: listOf([{ ...folder('link'), is_symlink: true }])
    });
    doubleClick(rows(widget)[0]);
    await settle();
    expect(requested()).toEqual(['list']);
  });

  it('draws a symlink to a folder as a file', async () => {
    const widget = await open({
      list: listOf([{ ...folder('link'), is_symlink: true }, folder('real')])
    });
    const iconOf = (name: string) =>
      rows(widget)[rowNames(widget).indexOf(name)].querySelector('svg')!.dataset
        .icon;
    expect(iconOf('link')).toBe('file');
    expect(iconOf('real')).toBe('folder');
    expect(rows(widget)[rowNames(widget).indexOf('link')].title).toContain(
      'Type: Symbolic link'
    );
  });

  it('keeps the refresh icon static while a folder loads', async () => {
    const slow = deferred<unknown>();
    const widget = await open({
      list: listOf([folder('a')]),
      'list?path=a': () => slow.promise
    });
    doubleClick(rows(widget)[0]);
    await jest.advanceTimersByTimeAsync(2000);
    expect(requested()).toEqual(['list', 'list?path=a']);
    expect(refreshButton(widget).classList).not.toContain('jp-mod-spinning');
    expect(veil(widget).hidden).toBe(true);

    slow.resolve(listOf([]));
    await settle();
    expect(refreshButton(widget).classList).not.toContain('jp-mod-spinning');
  });

  it('shows Folder is empty inside an empty folder', async () => {
    const widget = await open({
      list: listOf([folder('a')]),
      'list?path=a': listOf([])
    });
    doubleClick(rows(widget)[0]);
    await settle();
    const message = find(widget, '.jp-TrashPanel-empty');
    expect(message.textContent).toBe('Folder is empty');
    // Shown, with the display of the stylesheet (ACC-NAV-85-EMPTY-LINE)
    expect(message.style.display).toBe('');
  });

  it('shows Trash is empty at the top level', async () => {
    const widget = await open({ list: listOf([]) });
    expect(find(widget, '.jp-TrashPanel-empty').textContent).toBe(
      'Trash is empty'
    );
  });

  it('keeps the location on the background refresh', async () => {
    const widget = await openInsideA();
    await (widget as any)._refreshInBackground();
    expect(requested()).toEqual(['list', 'list?path=a', 'list?path=a']);
  });

  it('keeps the location on the reload after a delete', async () => {
    const widget = await openInsideA();
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const routes = nestedRoutes();
    routes.delete = { success: true };
    serve(routes);

    click(rows(widget)[rowNames(widget).indexOf('one.txt')]);
    void (widget as any)._commands.execute('trash:delete');
    await settle();
    expect(requested().slice(-2)).toEqual(['delete', 'list?path=a']);
  });

  it('keeps sort column and direction', async () => {
    const widget = await open(nestedRoutes());
    const sizeHeader = () =>
      find(widget, '.jp-TrashPanel-columnHeader .jp-TrashPanel-col-size');
    click(sizeHeader());
    click(sizeHeader());
    expect(sizeHeader().textContent).toBe('Size ▲');

    doubleClick(rows(widget)[rowNames(widget).indexOf('a')]);
    await settle();
    expect(sizeHeader().textContent).toBe('Size ▲');
  });

  it('lists the nearest parent when the folder in view is gone', async () => {
    const widget = await openInsideA();
    doubleClick(rows(widget)[rowNames(widget).indexOf('b')]);
    await settle();

    const routes = nestedRoutes();
    routes['list?path=a%2Fb'] = () => Promise.reject(httpError(404));
    serve(routes);
    await (widget as any)._refreshInBackground();

    expect(crumbs(widget).map(crumb => crumb.textContent)).toEqual([
      'Trash',
      'a'
    ]);
    expect(rowNames(widget).sort()).toEqual(['b', 'one.txt']);
  });

  it('stays where it is when a folder cannot be listed', async () => {
    const widget = await open({
      list: listOf([folder('a')]),
      'list?path=a': () => Promise.reject(httpError(500))
    });
    doubleClick(rows(widget)[0]);
    await settle();

    expect(showErrorMessage).toHaveBeenCalledTimes(1);
    expect(breadcrumb(widget).hidden).toBe(true);
    expect(rowNames(widget)).toEqual(['a']);
    await (widget as any)._refreshInBackground();
    expect(requested().slice(-1)).toEqual(['list']);
  });
});

describe('breadcrumb', () => {
  it('is hidden at the top level', async () => {
    const widget = await open(nestedRoutes());
    expect(breadcrumb(widget).hidden).toBe(true);
  });

  it('shows the path inside a folder', async () => {
    const widget = await openInsideA();
    doubleClick(rows(widget)[rowNames(widget).indexOf('b')]);
    await settle();
    expect(breadcrumb(widget).hidden).toBe(false);
    expect(breadcrumb(widget).textContent).toBe('Trash/a/b');
    expect(crumbs(widget).map(crumb => crumb.tagName)).toEqual([
      'BUTTON',
      'BUTTON',
      'SPAN'
    ]);
  });

  it('lists the level of a clicked segment', async () => {
    const widget = await openInsideA();
    doubleClick(rows(widget)[rowNames(widget).indexOf('b')]);
    await settle();

    click(crumbs(widget)[1]);
    await settle();
    expect(requested().slice(-1)).toEqual(['list?path=a']);
    expect(breadcrumb(widget).textContent).toBe('Trash/a');

    click(crumbs(widget)[0]);
    await settle();
    expect(requested().slice(-1)).toEqual(['list']);
    expect(breadcrumb(widget).hidden).toBe(true);
  });
});

describe('selection', () => {
  const two = () =>
    listOf([file('one.txt'), file('two.txt'), file('three.txt')]);

  it('survives the background refresh', async () => {
    const widget = await open({ list: two() });
    click(rows(widget)[rowNames(widget).indexOf('two.txt')]);
    expect(selectedNames(widget)).toEqual(['two.txt']);

    await (widget as any)._refreshInBackground();
    expect(selectedNames(widget)).toEqual(['two.txt']);
  });

  it('drops a row that is gone after the reload', async () => {
    const widget = await open({ list: two() });
    click(rows(widget)[rowNames(widget).indexOf('two.txt')]);
    serve({ list: listOf([file('one.txt')]) });

    await (widget as any)._refreshInBackground();
    expect(selectedNames(widget)).toEqual([]);
  });

  it('keeps the shift-click anchor across the background refresh', async () => {
    const widget = await open({ list: two() });
    const names = rowNames(widget);
    click(rows(widget)[0]);
    await (widget as any)._refreshInBackground();

    click(rows(widget)[2], { shiftKey: true });
    expect(selectedNames(widget)).toEqual(names);
  });

  it('is cleared when a folder is entered', async () => {
    const widget = await open(nestedRoutes());
    click(rows(widget)[rowNames(widget).indexOf('top.txt')]);
    expect(selectedNames(widget)).toEqual(['top.txt']);

    doubleClick(rows(widget)[rowNames(widget).indexOf('a')]);
    await settle();
    expect(selectedNames(widget)).toEqual([]);
  });

  it('is cleared when a folder is left', async () => {
    const widget = await openInsideA();
    click(rows(widget)[rowNames(widget).indexOf('one.txt')]);
    click(crumbs(widget)[0]);
    await settle();
    expect(selectedNames(widget)).toEqual([]);
  });

  it('restores every selected row inside a folder', async () => {
    const widget = await openInsideA();
    const routes = nestedRoutes();
    routes.restore = { success: true };
    serve(routes);

    click(rows(widget)[0]);
    click(rows(widget)[1], { ctrlKey: true });
    void (widget as any)._commands.execute('trash:restore');
    await settle();

    const bodies = request.mock.calls
      .filter(call => call[0] === 'restore')
      .map(call => JSON.parse(call[2].body).trash_path);
    expect(bodies.sort()).toEqual(['a/b', 'a/one.txt']);
  });

  it('starts the range at the clicked row after a sort change', async () => {
    const widget = await open({
      list: listOf([file('a.txt'), file('b.txt'), file('c.txt')])
    });
    const nameHeader = () =>
      find(widget, '.jp-TrashPanel-columnHeader .jp-TrashPanel-col-name');

    click(nameHeader());
    expect(rowNames(widget)).toEqual(['a.txt', 'b.txt', 'c.txt']);

    click(rows(widget)[0]);
    click(nameHeader());
    expect(rowNames(widget)).toEqual(['c.txt', 'b.txt', 'a.txt']);

    click(rows(widget)[rowNames(widget).indexOf('b.txt')], {
      shiftKey: true
    });
    expect(selectedNames(widget).sort()).toEqual(['a.txt', 'b.txt']);
  });
});

describe('keyboard model', () => {
  const three = () => listOf([file('a.txt'), file('b.txt'), file('c.txt')]);

  it('is one listbox tab stop and moves the active row with the arrows', async () => {
    const widget = await open({ list: three() });
    const list = listBox(widget);
    expect(list.tabIndex).toBe(0);
    expect(list.getAttribute('role')).toBe('listbox');
    expect(list.getAttribute('aria-multiselectable')).toBe('true');
    expect(list.getAttribute('aria-label')).toBe('Trash items');
    expect(rows(widget)[0].getAttribute('role')).toBe('option');
    expect(rows(widget)[0].getAttribute('aria-selected')).toBe('false');

    press(list, 'ArrowDown');
    expect(activeName(widget)).toBe('a.txt');
    expect(list.getAttribute('aria-activedescendant')).toBe(
      activeRow(widget)!.id
    );

    press(list, 'ArrowDown');
    expect(activeName(widget)).toBe('b.txt');

    press(list, 'ArrowUp');
    expect(activeName(widget)).toBe('a.txt');

    press(list, 'End');
    expect(activeName(widget)).toBe('c.txt');

    press(list, 'Home');
    expect(activeName(widget)).toBe('a.txt');
  });

  it('toggles the active row selection with Space', async () => {
    const widget = await open({ list: three() });
    const list = listBox(widget);

    press(list, 'ArrowDown');
    press(list, ' ');
    expect(selectedNames(widget)).toEqual(['a.txt']);
    expect(rows(widget)[0].getAttribute('aria-selected')).toBe('true');

    press(list, 'ArrowDown');
    press(list, ' ');
    expect(selectedNames(widget).sort()).toEqual(['a.txt', 'b.txt']);

    press(list, ' ');
    expect(selectedNames(widget)).toEqual(['a.txt']);
  });

  it('opens the active folder with Enter', async () => {
    const widget = await open(nestedRoutes());
    const list = listBox(widget);

    press(list, 'ArrowDown');
    expect(activeName(widget)).toBe('a');
    press(list, 'Enter');
    await settle();

    expect(requested()).toEqual(['list', 'list?path=a']);
  });

  it('opens the row menu with Shift+F10 and the menu key', async () => {
    const widget = await open({ list: three() });
    const list = listBox(widget);
    const opened = jest
      .spyOn((widget as any)._contextMenu, 'open')
      .mockImplementation(() => undefined);

    press(list, 'ArrowDown');
    press(list, 'F10', { shiftKey: true });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(selectedNames(widget)).toEqual(['a.txt']);

    press(list, 'ContextMenu');
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('keeps the active row across a background reload', async () => {
    const widget = await open({ list: three() });
    const list = listBox(widget);

    press(list, 'ArrowDown');
    press(list, 'ArrowDown');
    const id = activeRow(widget)!.id;

    serve({ list: three() });
    await (widget as any)._refreshInBackground();

    expect(activeName(widget)).toBe('b.txt');
    expect(activeRow(widget)!.id).toBe(id);
    expect(list.getAttribute('aria-activedescendant')).toBe(id);
  });

  it('rings only the active row of the focused list, never the list (DEF-PANEL-34-FOCUS-RING)', async () => {
    const style = document.createElement('style');
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    const widget = await openAttached({ list: three() });
    const list = listBox(widget);

    click(rows(widget)[1]);
    list.focus();
    // jsdom keeps the outline shorthand unexpanded
    const listOutline = getComputedStyle(list).outline;
    const rowOutline = getComputedStyle(activeRow(widget)!).outline;
    style.remove();

    expect(document.activeElement).toBe(list);
    expect(listOutline).toBe('none');
    expect(rowOutline).toContain('solid');
  });
});

describe('row ids', () => {
  it('renders a path with a lone surrogate and keeps its active id across a reload', async () => {
    const lone = 'broken-\uDCFF.txt';
    const routes = { list: listOf([{ name: 'lone', trash_path: lone }]) };
    const widget = await open(routes);
    expect(rowNames(widget)).toEqual(['lone']);

    const list = listBox(widget);
    press(list, 'ArrowDown');
    const id = activeRow(widget)!.id;
    expect(id).toMatch(/^jp-trash-row-/);

    serve(routes);
    await (widget as any)._refreshInBackground();

    expect(activeName(widget)).toBe('lone');
    expect(activeRow(widget)!.id).toBe(id);
    expect(list.getAttribute('aria-activedescendant')).toBe(id);
  });
});

describe('focus edges', () => {
  const three = () => listOf([file('a.txt'), file('b.txt'), file('c.txt')]);

  it('moves focus to the list when a focused breadcrumb is activated', async () => {
    const widget = await openAttached(nestedRoutes());
    const list = listBox(widget);
    // jsdom takes every focus() as keyboard focus, which activates the first row
    list.focus();
    press(list, 'Enter');
    await settle();
    expect(breadcrumb(widget).textContent).toBe('Trash/a');

    const trashCrumb = crumbs(widget)[0];
    trashCrumb.focus();
    click(trashCrumb);
    await settle();

    expect(breadcrumb(widget).hidden).toBe(true);
    expect(document.activeElement).toBe(list);
  });

  it('makes the first row of an entered folder active while the list keeps the keyboard focus (DEF-PANEL-34-FOCUS-RING)', async () => {
    const widget = await openAttached(nestedRoutes());
    const list = listBox(widget);
    list.focus();
    expect(activeName(widget)).toBe('a');

    press(list, 'Enter');
    await settle();

    expect(breadcrumb(widget).textContent).toBe('Trash/a');
    expect(document.activeElement).toBe(list);
    expect(activeRow(widget)).toBe(rows(widget)[0]);
    expect(list.getAttribute('aria-activedescendant')).toBe(rows(widget)[0].id);
  });

  it('keeps the list focused across a background reload', async () => {
    const widget = await openAttached({ list: three() });
    const list = listBox(widget);
    list.focus();
    expect(document.activeElement).toBe(list);

    serve({ list: three() });
    await (widget as any)._refreshInBackground();

    expect(rows(widget).length).toBe(3);
    expect(document.activeElement).toBe(list);
  });

  it('returns focus to the same breadcrumb depth after a background reload', async () => {
    const widget = await openAttached(nestedRoutes());
    doubleClick(rows(widget)[rowNames(widget).indexOf('a')]);
    await settle();
    doubleClick(rows(widget)[rowNames(widget).indexOf('b')]);
    await settle();
    expect(breadcrumb(widget).textContent).toBe('Trash/a/b');

    const aCrumb = crumbs(widget)[1];
    aCrumb.focus();
    expect(document.activeElement).toBe(aCrumb);

    serve(nestedRoutes());
    await (widget as any)._refreshInBackground();

    expect(document.activeElement).toBe(crumbs(widget)[1]);
    expect((document.activeElement as HTMLElement).textContent).toBe('a');
    expect(document.activeElement).not.toBe(aCrumb);
  });

  it('keeps focus on the same sort header across a reload', async () => {
    const widget = await openAttached({ list: three() });
    const nameHeader = find<HTMLButtonElement>(
      widget,
      '.jp-TrashPanel-columnHeader .jp-TrashPanel-col-name'
    );
    nameHeader.focus();
    expect(document.activeElement).toBe(nameHeader);

    serve({ list: three() });
    await (widget as any)._refreshInBackground();

    const rebuilt = find<HTMLButtonElement>(
      widget,
      '.jp-TrashPanel-columnHeader .jp-TrashPanel-col-name'
    );
    expect(document.activeElement).toBe(rebuilt);
  });

  it('moves focus to refresh when an empty reload hides a focused sort header', async () => {
    const widget = await openAttached({ list: three() });
    const nameHeader = find<HTMLButtonElement>(
      widget,
      '.jp-TrashPanel-columnHeader .jp-TrashPanel-col-name'
    );
    nameHeader.focus();

    serve({ list: listOf([]) });
    await (widget as any)._refreshInBackground();

    expect(find(widget, '.jp-TrashPanel-columnHeader').style.display).toBe(
      'none'
    );
    expect(document.activeElement).toBe(refreshButton(widget));
  });

  it('returns focus to the list and its active row when the keyboard menu closes', async () => {
    const widget = await openAttached({ list: three() });
    const list = listBox(widget);
    list.focus();
    press(list, 'ArrowDown');
    expect(activeName(widget)).toBe('b.txt');

    press(list, 'ContextMenu');
    await jest.advanceTimersByTimeAsync(50);
    expect(document.activeElement).not.toBe(list);

    (widget as any)._contextMenu.close();
    await jest.advanceTimersByTimeAsync(50);

    expect(document.activeElement).toBe(list);
    expect(activeName(widget)).toBe('b.txt');
    expect(list.getAttribute('aria-activedescendant')).toBe(
      activeRow(widget)!.id
    );
  });

  it('makes a clicked row active, so Space toggles it', async () => {
    const widget = await openAttached({ list: three() });
    const list = listBox(widget);
    click(rows(widget)[rowNames(widget).indexOf('b.txt')]);

    expect(activeName(widget)).toBe('b.txt');
    expect(list.getAttribute('aria-activedescendant')).toBe(
      activeRow(widget)!.id
    );

    press(list, ' ');
    expect(selectedNames(widget)).toEqual([]);
  });

  it('moves focus to refresh when emptying the trash hides the list', async () => {
    const widget = await openAttached({ list: three() });
    const list = listBox(widget);
    list.focus();
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    serve({ empty: { success: true, deleted_count: 3 }, list: listOf([]) });

    emptyButton(widget).click();
    await settle();

    expect(list.style.display).toBe('none');
    expect(document.activeElement).toBe(refreshButton(widget));
  });
});

describe('sort tie-break', () => {
  const unsorted = () => listOf([file('c.txt'), file('a.txt'), file('b.txt')]);

  it('sorts rows with an equal deletion date by name', async () => {
    const widget = await open({ list: unsorted() });
    expect(rowNames(widget)).toEqual(['a.txt', 'b.txt', 'c.txt']);
  });

  it('keeps the tie order in both directions', async () => {
    const widget = await open({ list: unsorted() });
    const deletedHeader = () =>
      find(widget, '.jp-TrashPanel-columnHeader .jp-TrashPanel-col-modified');

    expect(deletedHeader().textContent).toBe('Deleted ▼');
    expect(rowNames(widget)).toEqual(['a.txt', 'b.txt', 'c.txt']);

    click(deletedHeader());
    expect(deletedHeader().textContent).toBe('Deleted ▲');
    expect(rowNames(widget)).toEqual(['a.txt', 'b.txt', 'c.txt']);
  });
});

describe('load order', () => {
  it('skips the background refresh while a load is in flight', async () => {
    const slow = deferred<unknown>();
    const widget = await open({
      list: listOf([folder('a')]),
      'list?path=a': () => slow.promise
    });
    doubleClick(rows(widget)[0]);
    await jest.advanceTimersByTimeAsync(100);

    await (widget as any)._refreshInBackground();
    expect(requested()).toEqual(['list', 'list?path=a']);

    slow.resolve(listOf([file('one.txt', 'a')]));
    await settle();
    expect(rowNames(widget)).toEqual(['one.txt']);
  });

  it('lets the background refresh through a pending load only when it is stale', async () => {
    const slow = deferred<unknown>();
    const chase = deferred<unknown>();
    let opened = 0;
    const widget = await open({
      list: listOf([folder('a')]),
      'list?path=a': () => (opened++ === 0 ? slow.promise : chase.promise)
    });
    doubleClick(rows(widget)[0]);
    await jest.advanceTimersByTimeAsync(100);

    // Younger than the stale threshold, the pending load still blocks it
    await (widget as any)._refreshInBackground();
    expect(requested()).toEqual(['list', 'list?path=a']);

    // Past the threshold the chase re-requests the pending folder, not the root
    await jest.advanceTimersByTimeAsync(120000);
    const chasing = (widget as any)._refreshInBackground();
    expect(requested()).toEqual(['list', 'list?path=a', 'list?path=a']);

    // A second tick does not start a chase while the first one is in flight
    await (widget as any)._refreshInBackground();
    expect(requested()).toEqual(['list', 'list?path=a', 'list?path=a']);

    chase.resolve(listOf([file('fresh.txt', 'a')]));
    await chasing;
    await settle();
    expect(breadcrumb(widget).textContent).toBe('Trash/a');
    expect(rowNames(widget)).toEqual(['fresh.txt']);
  });

  it('measures the stale threshold from the oldest pending load', async () => {
    const hung = deferred<unknown>();
    const widget = await open({
      list: listOf([folder('a'), folder('b')]),
      'list?path=a': () => hung.promise,
      'list?path=b': listOf([file('in-b.txt', 'b')])
    });

    // Folder a hangs, then the newer load for folder b finishes
    doubleClick(rows(widget)[rowNames(widget).indexOf('a')]);
    await jest.advanceTimersByTimeAsync(100000);
    doubleClick(rows(widget)[rowNames(widget).indexOf('b')]);
    await settle();
    expect(rowNames(widget)).toEqual(['in-b.txt']);

    // The settled load no longer counts; only the hung one is past the threshold
    await jest.advanceTimersByTimeAsync(30000);
    serve({ 'list?path=b': listOf([file('fresh.txt', 'b')]) });
    const before = requested().length;
    await (widget as any)._refreshInBackground();

    expect(requested()).toHaveLength(before + 1);
    expect(requested()[before]).toBe('list?path=b');
    expect(breadcrumb(widget).textContent).toBe('Trash/b');
    expect(rowNames(widget)).toEqual(['fresh.txt']);
  });

  it('does not chase over a younger pending navigation', async () => {
    const hung = deferred<unknown>();
    const slow = deferred<unknown>();
    const widget = await open({
      list: listOf([folder('a'), folder('b')]),
      'list?path=a': () => hung.promise,
      'list?path=b': () => slow.promise
    });

    // Folder a hangs past the threshold, then a navigation to b starts
    doubleClick(rows(widget)[rowNames(widget).indexOf('a')]);
    await jest.advanceTimersByTimeAsync(121000);
    doubleClick(rows(widget)[rowNames(widget).indexOf('b')]);
    await jest.advanceTimersByTimeAsync(20000);

    // The newest pending load is 20 s old, so no background request is made
    const before = requested().length;
    await (widget as any)._refreshInBackground();
    expect(requested()).toHaveLength(before);

    // The navigation's own answer still renders
    slow.resolve(listOf([file('in-b.txt', 'b')]));
    await settle();
    expect(breadcrumb(widget).textContent).toBe('Trash/b');
    expect(rowNames(widget)).toEqual(['in-b.txt']);
  });

  it('does not chase on the age of a settled load', async () => {
    const hung = deferred<unknown>();
    const slow = deferred<unknown>();
    const widget = await open({
      list: listOf([folder('a'), folder('b')]),
      'list?path=a': () => hung.promise,
      'list?path=b': () => slow.promise
    });

    // Folder a hangs past the threshold, then a navigation to b starts
    doubleClick(rows(widget)[rowNames(widget).indexOf('a')]);
    await jest.advanceTimersByTimeAsync(121000);
    doubleClick(rows(widget)[rowNames(widget).indexOf('b')]);

    // Folder a's answer arrives after b started; a's target differs from the
    // newest request, so the superseded answer is dropped
    hung.resolve(listOf([file('in-a.txt', 'a')]));
    await settle();
    expect(breadcrumb(widget).textContent).toBe('Trash');

    // b is 29.4 s old; a's settled start must not fire a chase
    await jest.advanceTimersByTimeAsync(28800);
    const before = requested().length;
    await (widget as any)._refreshInBackground();
    expect(requested()).toHaveLength(before);

    slow.resolve(listOf([file('in-b.txt', 'b')]));
    await settle();
    expect(breadcrumb(widget).textContent).toBe('Trash/b');
    expect(rowNames(widget)).toEqual(['in-b.txt']);
  });

  it('renders a listing that answers after a chase has started', async () => {
    const slow = deferred<unknown>();
    const chase = deferred<unknown>();
    let opened = 0;
    const widget = await open({
      list: listOf([folder('a')]),
      'list?path=a': () => (opened++ === 0 ? slow.promise : chase.promise)
    });
    doubleClick(rows(widget)[0]);
    await jest.advanceTimersByTimeAsync(120000);

    // At the threshold the background refresh chases the same folder
    const chasing = (widget as any)._refreshInBackground();
    expect(requested()).toEqual(['list', 'list?path=a', 'list?path=a']);

    // The first listing answers at 130 s, after the chase started
    await jest.advanceTimersByTimeAsync(10000);
    slow.resolve(listOf([file('one.txt', 'a')]));
    await settle();

    expect(breadcrumb(widget).textContent).toBe('Trash/a');
    expect(rowNames(widget)).toEqual(['one.txt']);

    chase.resolve(listOf([file('one.txt', 'a')]));
    await chasing;
  });

  it('renders a chased answer for the pending folder over a newer chase', async () => {
    const hung = deferred<unknown>();
    const older = deferred<unknown>();
    const newer = deferred<unknown>();
    const answers = [hung.promise, older.promise, newer.promise];
    let opened = 0;
    const widget = await open({
      list: listOf([folder('a')]),
      'list?path=a': () => answers[opened++]
    });
    doubleClick(rows(widget)[0]);
    await jest.advanceTimersByTimeAsync(121000);

    // The first chase re-requests the pending folder and stays in flight
    const firstChase = (widget as any)._refreshInBackground();
    expect(requested()).toEqual(['list', 'list?path=a', 'list?path=a']);

    // A second chase for the same folder starts at the next stale boundary
    await jest.advanceTimersByTimeAsync(120000);
    const secondChase = (widget as any)._refreshInBackground();
    expect(requested()).toEqual([
      'list',
      'list?path=a',
      'list?path=a',
      'list?path=a'
    ]);

    // The first chase answers the newest requested location while the newer
    // request for that same location is still pending, so it renders
    older.resolve(listOf([file('first.txt', 'a')]));
    await firstChase;
    expect(breadcrumb(widget).textContent).toBe('Trash/a');
    expect(rowNames(widget)).toEqual(['first.txt']);

    newer.resolve(listOf([file('second.txt', 'a')]));
    await secondChase;
    await settle();
    expect(rowNames(widget)).toEqual(['second.txt']);
  });

  it('chases once per stale window while a load hangs', async () => {
    const hung = deferred<unknown>();
    const chased = deferred<unknown>();
    let opened = 0;
    const widget = await open({
      list: listOf([folder('a')]),
      'list?path=a': () => (opened++ === 0 ? hung.promise : chased.promise)
    });
    doubleClick(rows(widget)[0]);
    await jest.advanceTimersByTimeAsync(121000);

    // The first tick past the threshold starts a chase
    const first = (widget as any)._refreshInBackground();
    expect(requested()).toEqual(['list', 'list?path=a', 'list?path=a']);

    // 100 s into the chase's window, another tick starts no chase
    await jest.advanceTimersByTimeAsync(100000);
    await (widget as any)._refreshInBackground();
    expect(requested()).toEqual(['list', 'list?path=a', 'list?path=a']);

    // At the 120 s boundary the newest pending start is stale, so a second
    // chase starts even while the first one is still in flight
    await jest.advanceTimersByTimeAsync(20000);
    const second = (widget as any)._refreshInBackground();
    expect(requested()).toEqual([
      'list',
      'list?path=a',
      'list?path=a',
      'list?path=a'
    ]);

    // Both chases answer with the same listing and both render it
    chased.resolve(listOf([file('fresh.txt', 'a')]));
    await first;
    await second;
    await settle();
    expect(rowNames(widget)).toEqual(['fresh.txt']);

    // The original load is still pending past its window, so a later tick
    // chases again
    await jest.advanceTimersByTimeAsync(10000);
    serve({
      list: listOf([folder('a')]),
      'list?path=a': listOf([file('again.txt', 'a')])
    });
    await (widget as any)._refreshInBackground();
    expect(requested()).toEqual([
      'list',
      'list?path=a',
      'list?path=a',
      'list?path=a',
      'list?path=a'
    ]);
    expect(rowNames(widget)).toEqual(['again.txt']);
  });

  it('ignores a background response that a navigation overtook', async () => {
    const widget = await open(nestedRoutes());
    const stale = deferred<unknown>();
    const routes = nestedRoutes();
    routes.list = () => stale.promise;
    serve(routes);

    const background = (widget as any)._refreshInBackground();
    doubleClick(rows(widget)[rowNames(widget).indexOf('a')]);
    await settle();
    expect(breadcrumb(widget).textContent).toBe('Trash/a');

    stale.resolve(listOf([file('stale.txt')]));
    await background;
    expect(breadcrumb(widget).textContent).toBe('Trash/a');
    expect(rowNames(widget).sort()).toEqual(['b', 'one.txt']);
  });
});

describe('time column', () => {
  const timeOf = (widget: TrashWidget, name: string) =>
    rows(widget)[rowNames(widget).indexOf(name)].querySelector(
      '.jp-TrashPanel-col-modified'
    )!.textContent;

  it('is labelled Deleted', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    expect(
      find(widget, '.jp-TrashPanel-columnHeader .jp-TrashPanel-col-modified')
        .textContent
    ).toBe('Deleted \u25BC');
  });

  it('shows the age in a short form', async () => {
    jest.setSystemTime(new Date('2024-01-20T12:00:00'));
    const widget = await open({
      list: listOf([
        { ...file('ahead.txt'), deletion_date: '2024-01-20T13:00:00' },
        { ...file('minutes.txt'), deletion_date: '2024-01-20T11:01:00' },
        { ...file('hours.txt'), deletion_date: '2024-01-19T13:00:00' },
        { ...file('day.txt'), deletion_date: '2024-01-19T11:00:00' },
        { ...file('days.txt'), deletion_date: '2024-01-14T11:00:00' },
        { ...file('weeks.txt'), deletion_date: '2023-12-22T11:00:00' },
        { ...file('months.txt'), deletion_date: '2023-01-25T11:00:00' },
        { ...file('years.txt'), deletion_date: '2014-01-20T11:00:00' }
      ])
    });
    const shown = rowNames(widget).map(name => [name, timeOf(widget, name)]);
    expect(shown).toEqual([
      ['ahead.txt', 'just now'],
      ['minutes.txt', '59m ago'],
      ['hours.txt', '23h ago'],
      ['day.txt', 'yesterday'],
      ['days.txt', '6d ago'],
      ['weeks.txt', '4w ago'],
      ['months.txt', '12mo ago'],
      ['years.txt', '10y ago']
    ]);
  });
});

describe('failed reload after an action', () => {
  /** The action fails for the row, and the list request after it fails too. */
  const failing = (action: string): Record<string, Route> => ({
    list: () => Promise.reject(httpError(500)),
    [action]: () => Promise.reject(new Error('denied'))
  });

  /** The background reload logs its failure; the action does not wait for it. */
  function logReload() {
    return jest.spyOn(console, 'error').mockImplementation(() => undefined);
  }

  it('still reports the rows that could not be restored', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    serve(failing('restore'));
    const logged = logReload();

    await (widget as any)._restoreItems((widget as any)._items);
    await settle();
    expect(showErrorMessage).toHaveBeenCalledWith(
      'Restore Failed',
      'one.txt: denied'
    );
    expect(rowNames(widget)).toEqual(['one.txt']);
    expect(logged).toHaveBeenCalledWith(
      'Failed to load trash:',
      expect.objectContaining({ message: 'HTTP 500' })
    );
    logged.mockRestore();
  });

  it('still reports the rows that could not be deleted', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    serve(failing('delete'));
    const logged = logReload();

    await (widget as any)._deleteItems((widget as any)._items);
    await settle();
    expect(showErrorMessage).toHaveBeenCalledWith(
      'Delete Failed',
      'one.txt: denied'
    );
    expect(rowNames(widget)).toEqual(['one.txt']);
    expect(logged).toHaveBeenCalledWith(
      'Failed to load trash:',
      expect.objectContaining({ message: 'HTTP 500' })
    );
    logged.mockRestore();
  });
});

// ACC-KEYS-102-NEIGHBOUR-ROW, DEF-PANEL-39-LIST-JUMP
describe('neighbour row after a removal', () => {
  const names = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];
  const listWithout = (gone: string[]) =>
    listOf(names.filter(name => !gone.includes(name)).map(name => file(name)));

  /** Open six rows, right-click `name` and run menu item `index`. */
  async function removeFromMenu(
    name: string,
    index: number,
    action: Route,
    gone: string[]
  ): Promise<TrashWidget> {
    const routes = { list: listWithout([]) };
    const widget = await openAttached(routes);
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    rows(widget)[rowNames(widget).indexOf(name)].dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    );
    MessageLoop.flush();
    const menu = (widget as any)._contextMenu;
    expect(activeName(widget)).toBe(name);
    serve({
      list: listWithout(gone),
      [index === 0 ? 'restore' : 'delete']: action
    });
    menu.activeIndex = index;
    menu.triggerActiveItem();
    await settle();
    return widget;
  }

  it.each([
    ['Delete', 1],
    ['Restore', 0]
  ])(
    '%s of the active row 3 from a mouse-opened menu makes row 4 active',
    async (_, index) => {
      const widget = await removeFromMenu('r3', index as number, {}, ['r3']);
      expect(rowNames(widget)).toEqual(['r1', 'r2', 'r4', 'r5', 'r6']);
      expect(activeName(widget)).toBe('r4');
    }
  );

  it.each([
    ['Delete', 1],
    ['Restore', 0]
  ])('%s of the last row makes the new last row active', async (_, index) => {
    const widget = await removeFromMenu('r6', index as number, {}, ['r6']);
    expect(activeName(widget)).toBe('r5');
  });

  it('a multi-select delete of rows 2 to 4 makes row 5 active', async () => {
    const widget = await openAttached({ list: listWithout([]) });
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    click(rows(widget)[1]);
    click(rows(widget)[3], { shiftKey: true });
    rows(widget)[2].dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    );
    MessageLoop.flush();
    expect(selectedNames(widget)).toEqual(['r2', 'r3', 'r4']);
    serve({ list: listWithout(['r2', 'r3', 'r4']), delete: {} });
    const menu = (widget as any)._contextMenu;
    menu.activeIndex = 1;
    menu.triggerActiveItem();
    await settle();
    expect(rowNames(widget)).toEqual(['r1', 'r5', 'r6']);
    expect(activeName(widget)).toBe('r5');
  });

  it('a failed delete keeps its row and the active row', async () => {
    const widget = await removeFromMenu(
      'r3',
      1,
      () => Promise.reject(new Error('denied')),
      []
    );
    expect(showErrorMessage).toHaveBeenCalledWith(
      'Delete Failed',
      'r3: denied'
    );
    expect(rowNames(widget)).toEqual(names);
    expect(activeName(widget)).toBe('r3');
  });
});

describe('Empty Trash', () => {
  it('reports the items that could not be removed', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    serve({
      list: listOf([file('one.txt')]),
      empty: {
        success: false,
        deleted_count: 0,
        sources: [
          {
            id: 'xdg',
            label: 'Trash',
            deleted_count: 0,
            errors: ['one.txt: denied']
          }
        ]
      }
    });

    emptyButton(widget).click();
    await settle();
    expect(showErrorMessage).toHaveBeenCalledWith(
      'Empty All Bins Failed',
      'Trash: 0 items deleted\nTrash: one.txt: denied'
    );
    expect(Notification.emit).not.toHaveBeenCalled();
  });

  it('returns to the top level from inside a folder', async () => {
    const widget = await openInsideA();
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    serve({
      list: listOf([]),
      'list?path=a': () => Promise.reject(httpError(404)),
      empty: { success: true, deleted_count: 2 }
    });

    emptyButton(widget).click();
    await settle();
    expect(breadcrumb(widget).hidden).toBe(true);
    expect(summary(widget).textContent).toBe('0 items · 0 B');
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it('reports zero deleted rather than an empty notice', async () => {
    const widget = await open({ list: listOf([file('one.txt')]) });
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    serve({
      list: listOf([]),
      empty: { success: true, deleted_count: 0, sources: [] }
    });

    emptyButton(widget).click();
    await settle();
    const [message] = (Notification.emit as jest.Mock).mock.calls[0];
    expect(message).toBe('0 items deleted');
  });
});

describe('trash sources', () => {
  beforeEach(showVolumesOn);

  it('renders the returned sources in order, the home band above the main list and the others below it, absent ones omitted', async () => {
    const widget = await open(sourcedRoutes());

    // The xdg trash stays the main listing; its band holds no rows of its own
    expect(rowNames(widget)).toEqual(['one.txt']);
    expect(
      sectionOf(widget, 'xdg').querySelector('.jp-TrashPanel-sectionRow')
    ).toBeNull();

    // The column is the summary bar's next sibling, and the home section is
    // its first child; the other sections follow in the server's order
    expect(summary(widget).nextElementSibling).toBe(column(widget));
    expect(column(widget).firstElementChild).toBe(sectionOf(widget, 'xdg'));
    expect(sections(widget).map(element => element.dataset.source)).toEqual([
      'xdg',
      'cache',
      'home:alice'
    ]);

    // The breadcrumb, the sort headers and the main list live in the home
    // entries box
    expect(homeChrome(widget).contains(breadcrumb(widget))).toBe(true);
    expect(
      homeChrome(widget).contains(find(widget, '.jp-TrashPanel-columnHeader'))
    ).toBe(true);
    expect(homeEntries(widget).contains(listBox(widget))).toBe(true);

    // A source the server did not return has no section
    expect(widget.node.querySelector('[data-source="home:bob"]')).toBeNull();
  });

  it('reports each source count and size in its header', async () => {
    const widget = await open(sourcedRoutes());
    expect(sectionLabel(widget, 'cache').textContent).toBe(
      '/home/cache (12 items, 40 MB)'
    );
    expect(sectionLabel(widget, 'home:alice').textContent).toBe(
      '/home/alice (1 item, 2 KB)'
    );
  });

  it('keeps the count and size in their own non-shrinking span', async () => {
    const style = document.createElement('style');
    // jest runs from the repository root
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    const widget = await openAttached(sourcedRoutes());
    const label = sectionLabel(widget, 'cache');
    const count = label.querySelector<HTMLElement>(
      ':scope > .jp-TrashPanel-sectionCount'
    )!;
    const shrink = getComputedStyle(count).flexShrink;
    style.remove();

    expect(
      label.querySelector(':scope > .jp-TrashPanel-sectionText')!.textContent
    ).toBe('/home/cache');
    expect(count.textContent).toBe(' (12 items, 40 MB)');
    expect(shrink).toBe('0');
  });

  it('keeps the band one line, the label text titled with its trash folder', async () => {
    const style = document.createElement('style');
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    const widget = await openAttached(sourcedRoutes());
    const label = sectionLabel(widget, 'cache');
    const text = label.querySelector<HTMLElement>(
      ':scope > .jp-TrashPanel-sectionText'
    )!;
    const wrap = getComputedStyle(label).flexWrap;
    const textStyle = getComputedStyle(text);
    const ellipsis = [textStyle.textOverflow, textStyle.whiteSpace];
    style.remove();

    expect(text.title).toBe('/home/cache');
    expect(wrap).not.toBe('wrap');
    expect(ellipsis).toEqual(['ellipsis', 'nowrap']);
  });

  // ACC-BANDS-111-TRASH-TIP: the tooltip names the exact trash folder, not
  // the label, so two trashes whose labels look alike still read differently.
  it('titles the band with the exact trash folder', async () => {
    const routes = sourcedRoutes();
    routes.sources = [
      {
        ...sourceOf('xdg', 1, '5 B'),
        location: '/home/lab/.local/share/Trash'
      },
      { ...sourceOf('cache', 12, '40 MB'), location: '/mnt/data/.Trash-1000' }
    ];
    const widget = await open(routes);
    const titleOf = (id: string) =>
      sectionLabel(widget, id).querySelector<HTMLElement>(
        ':scope > .jp-TrashPanel-sectionText'
      )!.title;

    expect(titleOf('cache')).toBe('/mnt/data/.Trash-1000');
    expect(titleOf('xdg')).toBe('/home/lab/.local/share/Trash');
  });

  it('the open section takes its content height and the next band follows it', async () => {
    const style = document.createElement('style');
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    const routes = { ...sourcedRoutes(), list: listOf([]) };
    const widget = await openAttached(routes);
    const box = column(widget);
    const cap = getComputedStyle(box).maxHeight;
    const columnDisplay = getComputedStyle(box).display;
    // The shorthand resolves to overflow-x hidden and overflow-y auto
    const openOverflow = getComputedStyle(homeEntries(widget)).overflow;
    const foldedDisplay = getComputedStyle(
      sectionEntries(widget, 'cache')
    ).display;
    // ACC-NAV-85-EMPTY-LINE: the empty line is italic and never centered
    const emptyLine = getComputedStyle(find(widget, '.jp-TrashPanel-empty'));
    const emptyJustify = emptyLine.justifyContent;
    const emptyFontStyle = emptyLine.fontStyle;
    style.remove();

    // No 40 percent cap: the open box takes its content height, and the next
    // band follows it in the column
    expect(cap).not.toBe('40%');
    expect(columnDisplay).toBe('flex');
    expect(openOverflow).toBe('hidden auto');
    expect(foldedDisplay).toBe('none');
    expect(sectionOf(widget, 'xdg').nextElementSibling).toBe(
      sectionOf(widget, 'cache')
    );
    expect(emptyJustify).not.toBe('center');
    expect(emptyFontStyle).toBe('italic');
  });

  it('sends no second sources request while one is running', async () => {
    const held = deferred<unknown>();
    const routes = sourcedRoutes();
    const answer = routes.sources;
    routes.sources = () => held.promise;
    serve(routes);
    const sourceCalls = () =>
      request.mock.calls.filter(call => call[0] === 'sources').length;
    const widget = new TrashWidget(settings);

    void widget.refresh();
    void widget.refresh();
    await settle();
    expect(sourceCalls()).toBe(1);

    held.resolve(answer);
    await settle();
    expect(sectionHeader(widget, 'cache')).not.toBeNull();
    void widget.refresh();
    await settle();
    expect(sourceCalls()).toBe(2);
  });

  it('opens on a band click, writes the key, and reloads the same state', async () => {
    const widget = await open(sourcedRoutes());
    const header = sectionHeader(widget, 'cache');
    expect(header.tagName).toBe('BUTTON');
    expect(header.getAttribute('type')).toBe('button');
    // A fresh key opens the home section alone
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(header.getAttribute('aria-expanded')).toBe('false');
    // Every listing is prefetched, so a folded band already holds its rows;
    // the collapsed class keeps them out of sight and out of the tab order
    expect(sectionRows(widget, 'cache')).toHaveLength(1);
    expect(sectionOf(widget, 'cache').classList).toContain('jp-mod-collapsed');
    expect(sectionEntries(widget, 'cache').hasAttribute('inert')).toBe(true);

    // A click on the folded band opens it and folds every other
    click(header);
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(sectionRows(widget, 'cache')).toHaveLength(1);
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(
      sectionHeader(widget, 'home:alice').getAttribute('aria-expanded')
    ).toBe('false');
    expect(sectionLabel(widget, 'cache').textContent).toBe(
      '/home/cache (12 items, 40 MB)'
    );
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'xdg',
      'home:alice'
    ]);

    // A second click folds it, and nothing opens
    click(header);
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(sectionOf(widget, 'cache').classList).toContain('jp-mod-collapsed');
    expect(sectionEntries(widget, 'cache').hasAttribute('inert')).toBe(true);
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'xdg',
      'cache',
      'home:alice'
    ]);

    // A fresh widget reads the same key and draws every section folded
    const again = await open(sourcedRoutes());
    for (const id of ['xdg', 'cache', 'home:alice']) {
      expect(sectionHeader(again, id).getAttribute('aria-expanded')).toBe(
        'false'
      );
    }
    expect(sectionRows(again, 'cache')).toHaveLength(1);
    expect(sectionOf(again, 'cache').classList).toContain('jp-mod-collapsed');
    expect(sectionLabel(again, 'cache').textContent).toBe(
      '/home/cache (12 items, 40 MB)'
    );

    // A click on the folded cache band opens it again
    click(sectionHeader(again, 'cache'));
    expect(sectionHeader(again, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('toggles from the keyboard with Enter and Space', async () => {
    const widget = await openAttached(sourcedRoutes());
    const header = sectionHeader(widget, 'home:alice');
    header.focus();
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'true'
    );

    // Enter opens the folded band and folds the previous open section
    press(header, 'Enter');
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(sectionRows(widget, 'home:alice')).toHaveLength(1);
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'xdg',
      'cache'
    ]);
    expect(document.activeElement).toBe(header);

    // Space folds the now-open band and leaves the focus on it
    press(header, ' ');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'xdg',
      'cache',
      'home:alice'
    ]);
    expect(document.activeElement).toBe(header);
  });

  it('renders the main list and the cache section while a home listing is held', async () => {
    const held = deferred<unknown>();
    const routes = sourcedRoutes();
    routes['list?source=home%3Aalice'] = () => held.promise;
    const widget = await open(routes);

    // The xdg list and the cache section answer without the held source
    expect(rowNames(widget)).toEqual(['one.txt']);
    openBand(widget, 'cache');
    expect(sectionRows(widget, 'cache')).toHaveLength(1);
    expect(sectionRows(widget, 'home:alice')).toHaveLength(0);

    held.resolve(listOf([file('alice.txt')], '2 KB'));
    await settle();
    openBand(widget, 'home:alice');
    expect(sectionRows(widget, 'home:alice')).toHaveLength(1);
  });

  it('posts scope all from the clean-all dialog after naming every source', async () => {
    const widget = await open(sourcedRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const routes = sourcedRoutes();
    routes.empty = {
      success: true,
      deleted_count: 3,
      sources: [
        { id: 'xdg', label: 'Trash', deleted_count: 1, errors: [] },
        { id: 'cache', label: '/home/cache', deleted_count: 2, errors: [] },
        { id: 'home:alice', label: '/home/alice', deleted_count: 0, errors: [] }
      ]
    };
    serve(routes);

    await (widget as any)._commands.execute('trash:clean-all');
    await settle();

    const dialog = (showDialog as jest.Mock).mock.calls[0][0];
    expect(dialog.title).toBe('Empty All Bins');
    expect(dialog.body).toContain('Trash (1 item, 5 B)');
    expect(dialog.body).toContain('/home/cache (12 items, 40 MB)');
    expect(dialog.body).toContain('/home/alice (1 item, 2 KB)');

    const empty = request.mock.calls.find(call => call[0] === 'empty')!;
    expect(JSON.parse(empty[2].body)).toEqual({ scope: 'all' });

    // The run reports its per-source counts afterwards
    expect(showDialog).toHaveBeenCalledTimes(1);
    const [message, type, options] = (Notification.emit as jest.Mock).mock
      .calls[0];
    expect(message).toBe('3 items deleted');
    expect(type).toBe('success');
    expect(options).toEqual({ autoClose: 3000 });

    expect(Notification.dismiss).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(3000);
    expect(Notification.dismiss).toHaveBeenCalledWith('notice-1');
  });

  it('names the workspace root and posts scope workspace', async () => {
    PageConfig.setOption('serverRoot', '/home/lab/workspace');
    const widget = await open(sourcedRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const routes = sourcedRoutes();
    routes.empty = {
      success: true,
      deleted_count: 2,
      left_count: 3,
      sources: [
        { id: 'xdg', label: 'Trash', deleted_count: 1, errors: [] },
        { id: 'cache', label: '/home/cache', deleted_count: 1, errors: [] },
        { id: 'home:alice', label: '/home/alice', deleted_count: 0, errors: [] }
      ]
    };
    serve(routes);

    await (widget as any)._commands.execute('trash:clean-workspace');
    await settle();

    const dialog = (showDialog as jest.Mock).mock.calls[0][0];
    expect(dialog.title).toBe('Clean Workspace');
    expect(dialog.body).toContain('/home/lab/workspace');
    expect(dialog.body).toContain('Only entries under');
    expect(dialog.body).toContain('/home/cache (12 items, 40 MB)');
    expect(dialog.body).toContain('/home/alice (1 item, 2 KB)');

    const empty = request.mock.calls.find(call => call[0] === 'empty')!;
    expect(JSON.parse(empty[2].body)).toEqual({ scope: 'workspace' });

    // The run reports the per-source counts and the left count
    expect(showDialog).toHaveBeenCalledTimes(1);
    const [message, type] = (Notification.emit as jest.Mock).mock.calls[0];
    expect(message).toBe('2 items deleted; 3 items left');
    expect(type).toBe('success');
  });

  it('reports a confirmed source the empty answer omits as no longer available', async () => {
    const routes = sourcedRoutes();
    routes.sources = [
      sourceOf('xdg', 1, '5 B'),
      sourceOf('cache', 12, '40 MB')
    ];
    const widget = await open(routes);
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    routes.empty = {
      success: true,
      deleted_count: 1,
      sources: [{ id: 'xdg', label: 'Trash', deleted_count: 1, errors: [] }]
    };
    serve(routes);

    await (widget as any)._commands.execute('trash:clean-all');
    await settle();

    expect(showErrorMessage).toHaveBeenCalledTimes(1);
    const [title, body] = (showErrorMessage as jest.Mock).mock.calls[0];
    expect(title).toBe('Empty All Bins Failed');
    expect(body).toContain('the source is no longer available');
    expect(body).toContain('/home/cache');
    expect(Notification.emit).not.toHaveBeenCalled();
  });

  it('uses the singular left noun when the run leaves one item', async () => {
    PageConfig.setOption('serverRoot', '/home/lab/workspace');
    const widget = await open(sourcedRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const routes = sourcedRoutes();
    routes.empty = {
      success: true,
      deleted_count: 2,
      left_count: 1,
      sources: [
        { id: 'xdg', label: 'Trash', deleted_count: 1, errors: [] },
        { id: 'cache', label: '/home/cache', deleted_count: 1, errors: [] },
        { id: 'home:alice', label: '/home/alice', deleted_count: 0, errors: [] }
      ]
    };
    serve(routes);

    await (widget as any)._commands.execute('trash:clean-workspace');
    await settle();

    const [message] = (Notification.emit as jest.Mock).mock.calls[0];
    expect(message).toBe('2 items deleted; 1 item left');
  });

  it('uses the plural left noun when one item is deleted and three are left', async () => {
    PageConfig.setOption('serverRoot', '/home/lab/workspace');
    const widget = await open(sourcedRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const routes = sourcedRoutes();
    routes.empty = {
      success: true,
      deleted_count: 1,
      left_count: 3,
      sources: [
        { id: 'xdg', label: 'Trash', deleted_count: 1, errors: [] },
        { id: 'cache', label: '/home/cache', deleted_count: 0, errors: [] },
        { id: 'home:alice', label: '/home/alice', deleted_count: 0, errors: [] }
      ]
    };
    serve(routes);

    await (widget as any)._commands.execute('trash:clean-workspace');
    await settle();

    const [message] = (Notification.emit as jest.Mock).mock.calls[0];
    expect(message).toBe('1 item deleted; 3 items left');
  });

  it('keeps the notification within the cap with eight sources', async () => {
    PageConfig.setOption('serverRoot', '/home/lab/workspace');
    const widget = await open(sourcedRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const routes = sourcedRoutes();
    routes.empty = {
      success: true,
      deleted_count: 8,
      left_count: 9,
      sources: [
        { id: 'xdg', label: '~', deleted_count: 1, errors: [] },
        { id: 'cache', label: '/home/cache', deleted_count: 0, errors: [] },
        {
          id: 'home:alice',
          label: '/home/alice',
          deleted_count: 0,
          errors: []
        },
        {
          id: 'home:student01',
          label: '/home/student01',
          deleted_count: 1,
          errors: []
        },
        {
          id: 'home:student02',
          label: '/home/student02',
          deleted_count: 1,
          errors: []
        },
        {
          id: 'home:student03',
          label: '/home/student03',
          deleted_count: 1,
          errors: []
        },
        {
          id: 'home:student04',
          label: '/home/student04',
          deleted_count: 1,
          errors: []
        },
        {
          id: 'home:student05',
          label: '/home/student05',
          deleted_count: 1,
          errors: []
        },
        {
          id: 'home:student06',
          label: '/home/student06',
          deleted_count: 1,
          errors: []
        },
        {
          id: 'home:student07',
          label: '/home/student07',
          deleted_count: 1,
          errors: []
        }
      ]
    };
    serve(routes);

    await (widget as any)._commands.execute('trash:clean-workspace');
    await settle();

    const [message, type] = (Notification.emit as jest.Mock).mock.calls[0];
    expect(type).toBe('success');
    expect(message).toBe('8 items deleted; 9 items left');
    expect(message.length).toBeLessThanOrEqual(140);
  });

  it('renders no section for an absent source and an error header for an unreadable one', async () => {
    const routes = sourcedRoutes();
    routes.sources = [
      sourceOf('xdg', 1, '5 B'),
      sourceOf('cache', 0, '0 B', 'Permission denied')
    ];
    const widget = await open(routes);

    expect(widget.node.querySelector('[data-source="home:alice"]')).toBeNull();
    expect(sectionLabel(widget, 'cache').textContent).toContain(
      'Permission denied'
    );
    expect(sectionRows(widget, 'cache')).toHaveLength(0);
    expect(requested()).not.toContain('list?source=cache');
  });

  it('renders the error in the header when a section listing fails', async () => {
    const routes = sourcedRoutes();
    routes['list?source=cache'] = () => Promise.reject(httpError(500));
    const widget = await open(routes);

    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'false'
    );
    openBand(widget, 'cache');
    expect(sectionLabel(widget, 'cache').textContent).toContain('HTTP 500');
    expect(sectionRows(widget, 'cache')).toHaveLength(0);
  });

  it('carries no animation on the section header or caret', async () => {
    const widget = await open(sourcedRoutes());
    const header = sectionHeader(widget, 'cache');
    const caret = header.querySelector<HTMLElement>('.jp-TrashPanel-caret')!;

    expect(header.className).toBe('jp-TrashPanel-sectionHeader');
    expect(caret.className).toBe('jp-TrashPanel-caret');
    expect(header.getAttribute('aria-hidden')).toBeNull();
    expect(caret.getAttribute('aria-hidden')).toBe('true');
    for (const element of [header, caret]) {
      expect(element.style.getPropertyValue('animation')).toBe('');
      expect(element.style.getPropertyValue('transition')).toBe('');
    }
  });
});

describe('location trash sections', () => {
  beforeEach(showVolumesOn);

  const LOCATION = 'location:/mnt/data/.Trash-1000';
  const LISTING = 'list?source=location%3A%2Fmnt%2Fdata%2F.Trash-1000';

  /** The sourced routes plus a location trash holding two entries. */
  function locationRoutes(): Record<string, Route> {
    const routes = sourcedRoutes();
    routes.sources = [
      ...(routes.sources as ISource[]),
      sourceOf(LOCATION, 2, '3 KB')
    ];
    routes[LISTING] = listOf([file('a.txt'), file('b.txt')], '3 KB');
    return routes;
  }

  const locationRows = (widget: TrashWidget) => sectionRows(widget, LOCATION);

  const sectionMenuOpen = (widget: TrashWidget) =>
    jest
      .spyOn((widget as any)._sectionMenu, 'open')
      .mockImplementation(() => undefined);

  function rightClick(element: HTMLElement): void {
    element.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    );
  }

  it('renders as a section labelled with its location after the cache and home sections', async () => {
    const widget = await open(locationRoutes());

    expect(sections(widget).map(element => element.dataset.source)).toEqual([
      'xdg',
      'cache',
      'home:alice',
      LOCATION
    ]);
    expect(sectionLabel(widget, LOCATION).textContent).toBe(
      '/mnt/data (2 items, 3 KB)'
    );
    openBand(widget, LOCATION);
    expect(sectionList(widget, LOCATION).getAttribute('role')).toBe('listbox');
    expect(locationRows(widget).map(row => row.tabIndex)).toEqual([0, -1]);
  });

  it('opens the Restore menu on right-click and posts the source with the path', async () => {
    const widget = await open(locationRoutes());
    const opened = sectionMenuOpen(widget);
    openBand(widget, LOCATION);

    rightClick(locationRows(widget)[0]);
    expect(opened).toHaveBeenCalledTimes(1);
    const menu = (widget as any)._sectionMenu;
    expect(menu.items.map((item: any) => item.label)).toEqual([
      'Restore',
      '',
      'Hide Volumes'
    ]);

    const routes = locationRoutes();
    routes.sources = [
      sourceOf('xdg', 1, '5 B'),
      sourceOf('cache', 12, '40 MB'),
      sourceOf('home:alice', 1, '2 KB'),
      sourceOf(LOCATION, 1, '1 KB')
    ];
    routes[LISTING] = listOf([file('b.txt')], '1 KB');
    routes.restore = { success: true, restored_to: '/mnt/data/a.txt' };
    serve(routes);

    await menu.commands.execute(menu.items[0].command);
    await settle();

    const restore = request.mock.calls.find(call => call[0] === 'restore')!;
    expect(restore[2].method).toBe('POST');
    expect(JSON.parse(restore[2].body)).toEqual({
      trash_path: 'a.txt',
      source: LOCATION
    });
    // The section and its count reload; the main list is not asked again
    expect(sectionLabel(widget, LOCATION).textContent).toBe(
      '/mnt/data (1 item, 1 KB)'
    );
    expect(locationRows(widget)).toHaveLength(1);
    expect(requested().filter(endPoint => endPoint === 'list')).toHaveLength(1);
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it('turns off the panel hover while the Restore menu is open (ACC-SCOPE-84-ROW-HOVER)', async () => {
    const widget = await openAttached(locationRoutes());
    openBand(widget, LOCATION);

    rightClick(locationRows(widget)[0]);
    expect(widget.node.classList).toContain('jp-mod-contextMenuOpen');

    (widget as any)._sectionMenu.close();
    expect(widget.node.classList).not.toContain('jp-mod-contextMenuOpen');
  });

  it('opens the menu with Shift+F10 and the menu key on the focused row', async () => {
    const widget = await openAttached(locationRoutes());
    const opened = sectionMenuOpen(widget);
    openBand(widget, LOCATION);
    const row = locationRows(widget)[1];
    row.focus();
    expect(row.tabIndex).toBe(0);

    press(row, 'F10', { shiftKey: true });
    expect(opened).toHaveBeenCalledTimes(1);
    expect((widget as any)._sectionTarget.item.trash_path).toBe('b.txt');

    press(row, 'ContextMenu');
    expect(opened).toHaveBeenCalledTimes(2);

    press(row, 'F10');
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('moves the active row with the arrows, Home and End as one tab stop', async () => {
    const widget = await openAttached(locationRoutes());
    openBand(widget, LOCATION);
    const [first, second] = locationRows(widget);
    first.focus();

    press(first, 'ArrowDown');
    expect(document.activeElement).toBe(second);
    expect(locationRows(widget).map(row => row.tabIndex)).toEqual([-1, 0]);

    // The last row stays active past the end
    press(second, 'ArrowDown');
    expect(document.activeElement).toBe(second);

    press(second, 'Home');
    expect(document.activeElement).toBe(first);
    press(first, 'End');
    expect(document.activeElement).toBe(second);
    press(second, 'ArrowUp');
    expect(document.activeElement).toBe(first);
    expect(locationRows(widget).map(row => row.tabIndex)).toEqual([0, -1]);
  });

  it('keeps the focused row node when a refresh brings the same listing', async () => {
    const widget = await openAttached(locationRoutes());
    openBand(widget, LOCATION);
    const row = locationRows(widget)[1];
    row.focus();
    const asked = requested().filter(endPoint => endPoint === LISTING).length;

    await (widget as any)._refreshInBackground();
    await settle();

    expect(requested().filter(endPoint => endPoint === LISTING)).toHaveLength(
      asked + 1
    );
    expect(locationRows(widget)[1]).toBe(row);
    expect(document.activeElement).toBe(row);
  });

  // The first row hands the focus on to the next, the last one to the row before
  it.each([
    [0, ['b.txt', 'c.txt'], [0, -1]],
    [2, ['a.txt', 'b.txt'], [-1, 0]]
  ])(
    'focuses the former second row after a keyboard restore of row %d of three',
    async (restored, left, tabIndexes) => {
      const routes = locationRoutes();
      routes[LISTING] = listOf([file('a.txt'), file('b.txt'), file('c.txt')]);
      const widget = await openAttached(routes);
      sectionMenuOpen(widget);
      openBand(widget, LOCATION);
      const row = locationRows(widget)[restored];
      row.focus();
      press(row, 'F10', { shiftKey: true });

      const after = locationRoutes();
      after[LISTING] = listOf(left.map(name => file(name)));
      after.restore = { success: true, restored_to: '/mnt/data/x' };
      serve(after);
      await (widget as any)._commands.execute('trash:restore-from-source');
      await settle();

      expect((document.activeElement as HTMLElement).dataset.path).toBe(
        'b.txt'
      );
      expect(locationRows(widget).map(item => item.tabIndex)).toEqual(
        tabIndexes
      );
    }
  );

  it('shows the error of a 409 answer and keeps the row', async () => {
    const widget = await open(locationRoutes());
    sectionMenuOpen(widget);
    openBand(widget, LOCATION);
    rightClick(locationRows(widget)[0]);

    const routes = locationRoutes();
    routes.restore = () =>
      Promise.reject(
        Object.assign(new Error('Destination exists: /mnt/data/a.txt'), {
          response: { status: 409 }
        })
      );
    serve(routes);

    await (widget as any)._commands.execute('trash:restore-from-source');
    await settle();

    expect(showErrorMessage).toHaveBeenCalledWith(
      'Restore Failed',
      'a.txt: Destination exists: /mnt/data/a.txt'
    );
    expect(
      locationRows(widget).map(
        row => row.querySelector('.jp-TrashPanel-sectionName')!.textContent
      )
    ).toEqual(['a.txt', 'b.txt']);
    expect(veil(widget).hidden).toBe(true);
  });

  // ACC-SCOPE-92-RESTORE-ALL: if there is a trash, there is Restore
  it.each([
    ['cache', 'cache.bin'],
    ['home:alice', 'alice.txt']
  ])(
    'opens the Restore menu on a %s row by right-click and Shift+F10 and posts its source id',
    async (id, name) => {
      const widget = await openAttached(locationRoutes());
      const opened = sectionMenuOpen(widget);
      openBand(widget, id);
      const row = sectionRows(widget, id)[0];
      expect(sectionList(widget, id).getAttribute('role')).toBe('listbox');
      expect(row.getAttribute('role')).toBe('option');
      expect(row.tabIndex).toBe(0);
      expect(row.title).toContain(`Original: /home/user/${name}`);

      rightClick(row);
      expect(opened).toHaveBeenCalledTimes(1);
      row.focus();
      press(row, 'F10', { shiftKey: true });
      expect(opened).toHaveBeenCalledTimes(2);

      const routes = locationRoutes();
      routes[`list?source=${encodeURIComponent(id)}`] = listOf([]);
      routes.restore = { success: true, restored_to: `/home/user/${name}` };
      serve(routes);
      await (widget as any)._commands.execute('trash:restore-from-source');
      await settle();

      const restore = request.mock.calls.find(call => call[0] === 'restore')!;
      expect(JSON.parse(restore[2].body)).toEqual({
        trash_path: name,
        source: id
      });
      expect(sectionRows(widget, id)).toHaveLength(0);
      expect(showErrorMessage).not.toHaveBeenCalled();
    }
  );

  it('names the location source with its count and size in both clean dialogs', async () => {
    const widget = await open(locationRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: false } });

    await (widget as any)._commands.execute('trash:clean-all');
    await settle();
    await (widget as any)._commands.execute('trash:clean-workspace');
    await settle();

    const dialogs = (showDialog as jest.Mock).mock.calls.map(call => call[0]);
    expect(dialogs.map(dialog => dialog.title)).toEqual([
      'Empty All Bins',
      'Clean Workspace'
    ]);
    for (const dialog of dialogs) {
      expect(dialog.body).toContain('/mnt/data (2 items, 3 KB)');
    }
  });
});

describe('Show Volumes and the merged list', () => {
  const LOCATION = 'location:/mnt/data/.Trash-1000';
  const LISTING = 'list?source=location%3A%2Fmnt%2Fdata%2F.Trash-1000';

  const headerMenu = (widget: TrashWidget) => (widget as any)._headerMenu;

  function rightClick(element: HTMLElement): void {
    element.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    );
  }

  /** A row deleted at this hour, so the default newest-first sort orders it. */
  const at = (row: IRow, hour: number): IRow => ({
    ...row,
    deletion_date: `2024-01-14T${String(hour).padStart(2, '0')}:00:00`
  });

  /** The xdg trash and a location trash, each with its own byte total. */
  function mergedRoutes(): Record<string, Route> {
    return {
      sources: [sourceOf('xdg', 2, '1000 B'), sourceOf(LOCATION, 1, '2.0 KB')],
      list: {
        ...listOf([at(file('one.txt'), 9), at(file('three.txt'), 11)]),
        total_size: 1000
      },
      [LISTING]: { ...listOf([at(folder('d'), 10)]), total_size: 2048 }
    };
  }

  const rowOf = (widget: TrashWidget, source: string, name: string) =>
    rows(widget).find(
      row =>
        row.dataset.source === source &&
        row.querySelector('.jp-TrashPanel-item-name')!.textContent === name
    )!;

  it.each([
    ['unset', null],
    ['unreadable', '{not json']
  ])(
    'is off while the saved choice is %s: no section, and the header menu holds Show Volumes unchecked',
    async (_, saved) => {
      if (saved !== null) {
        window.localStorage.setItem(SHOW_VOLUMES_KEY, saved);
      }
      const widget = await open(sourcedRoutes());
      expect(sections(widget)).toHaveLength(0);

      const opened = jest
        .spyOn(headerMenu(widget), 'open')
        .mockImplementation(() => undefined);
      rightClick(find(widget, '.jp-TrashPanel-header'));
      expect(opened).toHaveBeenCalledTimes(1);
      const items = headerMenu(widget).items;
      expect(items.map((item: any) => item.label)).toEqual(['Show Volumes']);
      expect(items[0].isToggled).toBe(false);
    }
  );

  it('draws the sections when run, saves the choice, and a new widget starts with it on', async () => {
    const widget = await open(sourcedRoutes());

    await (widget as any)._commands.execute('trash:show-volumes');
    await settle();
    expect(sections(widget).map(element => element.dataset.source)).toEqual([
      'xdg',
      'cache',
      'home:alice'
    ]);
    // While on, the main list is the XDG trash only
    expect(rowNames(widget)).toEqual(['one.txt']);
    expect(window.localStorage.getItem(SHOW_VOLUMES_KEY)).toBe('true');

    const again = await open(sourcedRoutes());
    expect(sections(again)).toHaveLength(3);
    expect(headerMenu(again).items[0].label).toBe('Hide Volumes');
    expect(headerMenu(again).items[0].isToggled).toBe(false);

    // Running it again removes the sections
    await (again as any)._commands.execute('trash:show-volumes');
    await settle();
    expect(sections(again)).toHaveLength(0);
    expect(window.localStorage.getItem(SHOW_VOLUMES_KEY)).toBe('false');
  });

  // ACC-SCOPE-103-HIDE-VOLUMES: the entry names what it does, with no check mark
  it('labels the entry Hide Volumes while the volumes show and Show Volumes while hidden, with no check mark, and notifies each flip', async () => {
    const widget = await open(sourcedRoutes());
    const commands = (widget as any)._commands;
    const changed = jest.fn();
    commands.commandChanged.connect((_: unknown, args: any) =>
      changed(args.id)
    );
    expect(commands.label('trash:show-volumes')).toBe('Show Volumes');
    expect(commands.isToggled('trash:show-volumes')).toBe(false);

    await commands.execute('trash:show-volumes');
    await settle();
    expect(commands.label('trash:show-volumes')).toBe('Hide Volumes');
    expect(commands.isToggled('trash:show-volumes')).toBe(false);
    expect(changed).toHaveBeenCalledWith('trash:show-volumes');

    changed.mockClear();
    await commands.execute('trash:show-volumes');
    await settle();
    expect(commands.label('trash:show-volumes')).toBe('Show Volumes');
    expect(changed).toHaveBeenCalledWith('trash:show-volumes');
  });

  it('merges a location answering later into the sorted main list and sums the summary', async () => {
    const held = deferred<unknown>();
    const routes = mergedRoutes();
    const listing = routes[LISTING];
    routes[LISTING] = () => held.promise;
    const widget = await open(routes);

    // The xdg rows show while the location is still unanswered
    expect(rowNames(widget)).toEqual(['three.txt', 'one.txt']);
    expect(summary(widget).textContent).toBe('2 items · 0 B');

    // A refresh sends no second request for the pending location
    void widget.refresh();
    await settle();
    expect(requested().filter(endPoint => endPoint === LISTING)).toHaveLength(
      1
    );

    held.resolve(listing);
    await settle();
    expect(rowNames(widget)).toEqual(['three.txt', 'd', 'one.txt']);
    expect(rowOf(widget, LOCATION, 'd')).toBeDefined();
    expect(summary(widget).textContent).toBe('3 items · 3.0 KB');
    expect(sections(widget)).toHaveLength(0);

    // Show Volumes on: the XDG rows only, and the location as a section
    await (widget as any)._commands.execute('trash:show-volumes');
    await settle();
    expect(rowNames(widget)).toEqual(['three.txt', 'one.txt']);
    expect(sections(widget).map(element => element.dataset.source)).toEqual([
      'xdg',
      LOCATION
    ]);
  });

  it('turning Show Volumes on drops the merged location row at once, before the next list answers', async () => {
    const routes = mergedRoutes();
    routes.list = listOf([file('one.txt')]);
    const widget = await open(routes);
    expect(rowNames(widget).sort()).toEqual(['d', 'one.txt']);

    const held = deferred<unknown>();
    serve({ ...routes, list: () => held.promise });
    await (widget as any)._commands.execute('trash:show-volumes');
    await settle();
    expect(rowNames(widget)).toEqual(['one.txt']);
    held.resolve(routes.list);
    await settle();
  });

  it('gives one name in two sources two rows, each its own identity', async () => {
    const routes = mergedRoutes();
    routes[LISTING] = listOf([file('one.txt')]);
    const widget = await openAttached(routes);

    expect(rowNames(widget).filter(name => name === 'one.txt')).toHaveLength(2);
    const ids = rows(widget).map(row => row.id);
    expect(new Set(ids).size).toBe(ids.length);

    const located = rowOf(widget, LOCATION, 'one.txt');
    click(located);
    expect(selectedNames(widget)).toEqual(['one.txt']);
    expect(located.classList).toContain('jp-mod-selected');
    expect(listBox(widget).getAttribute('aria-activedescendant')).toBe(
      located.id
    );
  });

  it('sends the location source id on restore, delete and folder entry of a location row', async () => {
    const routes = mergedRoutes();
    routes[LISTING] = {
      ...listOf([at(file('a.txt'), 12), at(folder('d'), 10)]),
      total_size: 2048
    };
    routes.restore = { success: true, restored_to: '/mnt/data/a.txt' };
    routes.delete = { success: true };
    routes[`${LISTING}&path=d`] = listOf([file('inner.txt', 'd')]);
    const widget = await open(routes);
    jest
      .spyOn((widget as any)._contextMenu, 'open')
      .mockImplementation(() => undefined);
    const bodyOf = (endPoint: string) =>
      JSON.parse(
        request.mock.calls.find(call => call[0] === endPoint)![2].body
      );

    rightClick(rowOf(widget, LOCATION, 'a.txt'));
    await (widget as any)._commands.execute('trash:restore');
    await settle();
    expect(bodyOf('restore')).toEqual({
      trash_path: 'a.txt',
      source: LOCATION
    });

    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    rightClick(rowOf(widget, LOCATION, 'a.txt'));
    await (widget as any)._commands.execute('trash:delete');
    await settle();
    expect(bodyOf('delete')).toEqual({ trash_path: 'a.txt', source: LOCATION });

    doubleClick(rowOf(widget, LOCATION, 'd'));
    await settle();
    expect(requested()).toContain(`${LISTING}&path=d`);
    expect(rowNames(widget)).toEqual(['inner.txt']);
    expect(rows(widget)[0].dataset.source).toBe(LOCATION);

    // The breadcrumb returns to the merged top level
    click(crumbs(widget)[0]);
    await settle();
    expect(rowNames(widget)).toEqual(['a.txt', 'three.txt', 'd', 'one.txt']);
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it('draws a location answering before the XDG trash on the first load, then merges the XDG rows', async () => {
    const held = deferred<unknown>();
    const routes = mergedRoutes();
    const listing = routes.list;
    routes.list = () => held.promise;
    serve(routes);
    const widget = new TrashWidget(settings);
    void widget.refresh();
    await settle();
    expect(rowNames(widget)).toEqual(['d']);
    expect(veil(widget).hidden).toBe(true);

    held.resolve(listing);
    await settle();
    expect(rowNames(widget)).toEqual(['three.txt', 'd', 'one.txt']);
    expect(summary(widget).textContent).toBe('3 items · 3.0 KB');
  });

  it("shows 'Trash is empty' only once every source has answered with 0 items", async () => {
    const xdg = deferred<unknown>();
    const located = deferred<unknown>();
    serve({
      sources: [sourceOf('xdg'), sourceOf(LOCATION)],
      list: () => xdg.promise,
      [LISTING]: () => located.promise
    });
    const widget = new TrashWidget(settings);
    const emptyLine = () => find(widget, '.jp-TrashPanel-empty');
    void widget.refresh();
    await settle();
    expect(emptyLine().style.display).toBe('none');

    xdg.resolve(listOf([]));
    await settle();
    expect(emptyLine().style.display).toBe('none');

    located.resolve(listOf([]));
    await settle();
    expect(emptyLine().style.display).toBe('');
    expect(emptyLine().textContent).toBe('Trash is empty');
  });

  /** Hold the next two requests of an end point until the test answers them. */
  function holdRoute(routes: Record<string, Route>, endPoint: string) {
    const early = deferred<unknown>();
    const fresh = deferred<unknown>();
    let calls = 0;
    routes[endPoint] = () => (calls++ === 0 ? early.promise : fresh.promise);
    return { early, fresh };
  }

  /**
   * Start a location listing with a refresh, held until the test answers it,
   * and hold the next one too.
   */
  async function holdListings(
    widget: TrashWidget,
    routes: Record<string, Route>
  ) {
    const held = holdRoute(routes, LISTING);
    void widget.refresh();
    await settle();
    return held;
  }

  /** Follow an action's promise. */
  function track(action: Promise<void>): { done: boolean } {
    const state = { done: false };
    void action.then(() => (state.done = true));
    return state;
  }

  /** A row of this size in bytes. */
  const sized = (row: IRow, size: number): IRow => ({ ...row, size });

  /** A per-source entry of a clean response, with no error. */
  const cleaned = (id: string) => ({
    id,
    label: sourceOf(id).label,
    deleted_count: 1,
    errors: []
  });

  it('removes a deleted location row and lowers the veil before the location lists again, and drops a listing that started before it', async () => {
    const routes = mergedRoutes();
    const before = {
      ...listOf([
        at(sized(file('a.txt'), 1024), 12),
        at(sized(folder('d'), 2048), 10)
      ]),
      total_size: 3072
    };
    routes[LISTING] = before;
    routes.delete = { success: true };
    const widget = await open(routes);
    expect(summary(widget).textContent).toBe('4 items · 4.0 KB');
    const { early, fresh } = await holdListings(widget, routes);

    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const item = (widget as any)._items.find(
      (row: any) => row.source === LOCATION && row.name === 'a.txt'
    );
    const action = track((widget as any)._deleteItems([item]));
    await settle();
    // The delete answered: the veil is down and its row is gone at once
    expect(action.done).toBe(true);
    expect(veil(widget).hidden).toBe(true);
    expect(rowNames(widget)).toEqual(['three.txt', 'd', 'one.txt']);
    expect(summary(widget).textContent).toBe('3 items · 3.0 KB');

    // The listing asked for before the delete answers late with the old rows
    early.resolve(before);
    await settle();
    expect(rowNames(widget)).toEqual(['three.txt', 'd', 'one.txt']);
    expect(summary(widget).textContent).toBe('3 items · 3.0 KB');

    // The fresh listing redraws the location's rows when it answers
    fresh.resolve({
      ...listOf([at(sized(folder('d'), 2048), 10), at(file('e.txt'), 8)]),
      total_size: 2048
    });
    await settle();
    expect(rowNames(widget)).toEqual(['three.txt', 'd', 'one.txt', 'e.txt']);
  });

  it('removes a deleted XDG row while the location listing is held, keeps the row whose delete failed, and ignores the pre-action listings', async () => {
    const routes = mergedRoutes();
    const xdgBefore = {
      ...listOf([
        at(sized(file('one.txt'), 100), 9),
        at(sized(file('three.txt'), 200), 11)
      ]),
      total_size: 300
    };
    routes.list = xdgBefore;
    let deletes = 0;
    routes.delete = () =>
      deletes++ === 0
        ? Promise.resolve({ success: true })
        : Promise.reject(new Error('denied'));
    const widget = await open(routes);
    expect(summary(widget).textContent).toBe('3 items · 2.3 KB');
    const locationBefore = routes[LISTING];
    const main = holdRoute(routes, 'list');
    const located = holdRoute(routes, LISTING);
    void widget.refresh();
    await settle();

    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const items = ['one.txt', 'three.txt'].map(name =>
      (widget as any)._items.find((row: any) => row.name === name)
    );
    const action = track((widget as any)._deleteItems(items));
    await settle();
    expect(action.done).toBe(true);
    expect(veil(widget).hidden).toBe(true);
    // one.txt's delete succeeded, three.txt's failed and its row stays
    expect(rowNames(widget)).toEqual(['three.txt', 'd']);
    expect(summary(widget).textContent).toBe('2 items · 2.2 KB');
    expect(showErrorMessage).toHaveBeenCalledWith(
      'Delete Failed',
      'three.txt: denied'
    );

    // The listings asked for before the delete answer late with the old rows
    main.early.resolve(xdgBefore);
    located.early.resolve(locationBefore);
    await settle();
    expect(rowNames(widget)).toEqual(['three.txt', 'd']);
    expect(summary(widget).textContent).toBe('2 items · 2.2 KB');

    main.fresh.resolve({
      ...listOf([at(sized(file('three.txt'), 200), 11)]),
      total_size: 200
    });
    located.fresh.resolve(locationBefore);
    await settle();
    expect(rowNames(widget)).toEqual(['three.txt', 'd']);
  });

  it('removes every source row once Empty All Bins answers with no errors, before the sources list again', async () => {
    const routes = mergedRoutes();
    routes.empty = {
      success: true,
      deleted_count: 3,
      sources: [cleaned('xdg'), cleaned(LOCATION)]
    };
    const widget = await open(routes);
    expect(emptyButton(widget).disabled).toBe(false);
    const before = routes[LISTING];
    const { early, fresh } = await holdListings(widget, routes);
    routes.list = listOf([]);
    routes.sources = [sourceOf('xdg', 0, '0 B'), sourceOf(LOCATION, 0, '0 B')];

    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const action = track((widget as any)._cleanSources('all'));
    await settle();
    expect(action.done).toBe(true);
    expect(veil(widget).hidden).toBe(true);
    expect(rowNames(widget)).toEqual([]);
    expect(summary(widget).textContent).toBe('0 items · 0 B');
    expect(emptyButton(widget).disabled).toBe(true);

    early.resolve(before);
    await settle();
    expect(rowNames(widget)).toEqual([]);
    expect(summary(widget).textContent).toBe('0 items · 0 B');

    fresh.resolve(listOf([]));
    await settle();
    expect(rowNames(widget)).toEqual([]);
  });

  it('removes only the rows under the notebook root of each source Clean Workspace reports without errors', async () => {
    PageConfig.setOption('serverRoot', '/home/user/');
    const routes = mergedRoutes();
    const outside = listOf([at(folder('d'), 10)]);
    outside.items[0].original_path = '/srv/d';
    routes[LISTING] = outside;
    routes.empty = {
      success: true,
      deleted_count: 2,
      sources: [cleaned('xdg'), cleaned(LOCATION)],
      left_count: 1
    };
    const widget = await open(routes);
    expect(rowNames(widget)).toEqual(['three.txt', 'd', 'one.txt']);
    // Both sources list again after the clean, held unanswered
    holdRoute(routes, 'list');
    holdRoute(routes, LISTING);

    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    await (widget as any)._cleanSources('workspace');
    await settle();
    expect(rowNames(widget)).toEqual(['d']);
  });

  it('removes the rows of a section its band empty emptied before the section lists again, with Show Volumes on', async () => {
    showVolumesOn();
    const routes = mergedRoutes();
    routes.empty = { success: true, deleted_count: 1 };
    const widget = await open(routes);
    openBand(widget, LOCATION);
    expect(sectionRows(widget, LOCATION)).toHaveLength(1);
    const before = routes[LISTING];
    const { early, fresh } = await holdListings(widget, routes);
    routes.sources = [
      sourceOf('xdg', 2, '1000 B'),
      sourceOf(LOCATION, 0, '0 B')
    ];

    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const action = track((widget as any)._emptySource(LOCATION));
    await settle();
    expect(action.done).toBe(true);
    expect(veil(widget).hidden).toBe(true);
    expect(sectionRows(widget, LOCATION)).toHaveLength(0);

    early.resolve(before);
    await settle();
    expect(sectionRows(widget, LOCATION)).toHaveLength(0);

    fresh.resolve(listOf([]));
    await settle();
    expect(sectionRows(widget, LOCATION)).toHaveLength(0);
  });

  // ACC-SCOPE-92-RESTORE-ALL: if there is a trash, there is Restore
  it.each([
    ['cache', 'cache.bin'],
    ['home:alice', 'alice.txt']
  ])(
    'offers Restore first on a %s row of the merged list and posts its source id',
    async (id, name) => {
      const widget = await open(sourcedRoutes());
      const commands = (widget as any)._commands;
      jest
        .spyOn((widget as any)._contextMenu, 'open')
        .mockImplementation(() => undefined);

      rightClick(rowOf(widget, id, name));
      expect(commands.isVisible('trash:restore')).toBe(true);
      expect(
        (widget as any)._contextMenu.items.map((item: any) => item.command)
      ).toEqual(['trash:restore', 'trash:delete', '', 'trash:show-volumes']);

      const routes = sourcedRoutes();
      routes[`list?source=${encodeURIComponent(id)}`] = listOf([]);
      routes.restore = { success: true, restored_to: `/home/user/${name}` };
      serve(routes);
      await commands.execute('trash:restore');
      await settle();

      const restore = request.mock.calls.find(call => call[0] === 'restore')!;
      expect(JSON.parse(restore[2].body)).toEqual({
        trash_path: name,
        source: id
      });
      expect(rows(widget).some(row => row.dataset.source === id)).toBe(false);
      expect(showErrorMessage).not.toHaveBeenCalled();
    }
  );
});

// ACC-SCOPE-100-MENU-EVERYWHERE: every right-click in the panel offers Show Volumes
describe('Show Volumes in every right-click', () => {
  /** Right-click an element and return the event, to read defaultPrevented. */
  function rightClick(element: HTMLElement): MouseEvent {
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true
    });
    element.dispatchEvent(event);
    return event;
  }

  const menuOpen = (widget: TrashWidget, menu: string) =>
    jest
      .spyOn((widget as any)[menu], 'open')
      .mockImplementation(() => undefined);

  it.each([
    ['the summary bar', '.jp-TrashPanel-summary'],
    ['the main list empty space', '.jp-TrashPanel-list'],
    ['the empty line', '.jp-TrashPanel-empty'],
    ['the breadcrumb', '.jp-TrashPanel-breadcrumb'],
    ['a section band', '.jp-TrashPanel-sectionBand'],
    ['a section fold toggle', '.jp-TrashPanel-sectionHeader'],
    [
      'a section trash button',
      '.jp-TrashPanel-section .jp-TrashPanel-sectionEmpty'
    ]
  ])(
    'opens the Show Volumes menu on %s and stops the browser menu',
    async (_, selector) => {
      showVolumesOn();
      const widget = await open(sourcedRoutes());
      const opened = menuOpen(widget, '_headerMenu');

      const event = rightClick(find(widget, selector));
      expect(opened).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      const items = (widget as any)._headerMenu.items;
      expect(items.map((item: any) => item.label)).toEqual(['Hide Volumes']);
      expect(items[0].isToggled).toBe(false);
    }
  );

  it('ends the section row menu with a separator and Show Volumes after Restore', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    const opened = menuOpen(widget, '_sectionMenu');
    const header = menuOpen(widget, '_headerMenu');
    openBand(widget, 'cache');

    const event = rightClick(sectionRows(widget, 'cache')[0]);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(header).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    const items = (widget as any)._sectionMenu.items;
    expect(items.map((item: any) => item.type)).toEqual([
      'command',
      'separator',
      'command'
    ]);
    expect(items.map((item: any) => item.command)).toEqual([
      'trash:restore-from-source',
      '',
      'trash:show-volumes'
    ]);
  });

  it('ends the main row menu with a separator and Show Volumes after Restore and Delete', async () => {
    const widget = await open(sourcedRoutes());
    const opened = menuOpen(widget, '_contextMenu');
    const header = menuOpen(widget, '_headerMenu');

    const event = rightClick(rows(widget)[0]);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(header).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    const items = (widget as any)._contextMenu.items;
    expect(items.map((item: any) => item.type)).toEqual([
      'command',
      'command',
      'separator',
      'command'
    ]);
    expect(items.map((item: any) => item.command)).toEqual([
      'trash:restore',
      'trash:delete',
      '',
      'trash:show-volumes'
    ]);
  });

  it('turns the sections off when run from the menu of a section band', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    expect(sections(widget)).toHaveLength(3);
    const opened = menuOpen(widget, '_headerMenu');

    rightClick(find(widget, '.jp-TrashPanel-sectionBand'));
    expect(opened).toHaveBeenCalledTimes(1);
    const entry = (widget as any)._headerMenu.items[0];
    await (widget as any)._commands.execute(entry.command, entry.args);
    await settle();
    expect(sections(widget)).toHaveLength(0);
    expect(widget.showVolumes).toBe(false);
  });

  // ACC-SCOPE-100-MENU-EVERYWHERE: the focus the menu takes comes back to the panel
  describe('focus after the menu', () => {
    /** Right-click an element and let the opened menu take the focus. */
    function openMenuOn(element: HTMLElement): void {
      rightClick(element);
      MessageLoop.flush();
    }

    /** Run the menu item at an index, as Enter on it does. */
    function choose(menu: any, index: number): void {
      menu.activeIndex = index;
      menu.triggerActiveItem();
    }

    it('Show Volumes off from the menu of a focused fold toggle focuses the main list', async () => {
      showVolumesOn();
      const widget = await openAttached(sourcedRoutes());
      const band = sectionHeader(widget, 'cache');
      band.focus();
      openMenuOn(band);
      expect(document.activeElement).not.toBe(band);

      choose((widget as any)._headerMenu, 0);
      expect(sections(widget)).toHaveLength(0);
      expect(document.activeElement).toBe(listBox(widget));
    });

    it('Escape from the menu of a focused fold toggle focuses the fold toggle', async () => {
      showVolumesOn();
      const widget = await openAttached(sourcedRoutes());
      const band = sectionHeader(widget, 'cache');
      band.focus();
      openMenuOn(band);
      const menu = (widget as any)._headerMenu;
      expect(document.activeElement).not.toBe(band);

      press(menu.node, 'Escape', { keyCode: 27 });
      expect(menu.isAttached).toBe(false);
      expect(document.activeElement).toBe(band);
    });

    // DEF-PANEL-44-MENU-FOCUS: a disabled button cannot take the focus back
    it('Escape from the menu of a disabled band trash button focuses that band fold toggle', async () => {
      showVolumesOn();
      const routes = sourcedRoutes();
      routes.sources = [
        sourceOf('xdg', 1, '5 B'),
        sourceOf('cache', 0, '0 B'),
        sourceOf('home:alice', 1, '2 KB')
      ];
      routes['list?source=cache'] = listOf([]);
      const widget = await openAttached(routes);
      const button = sectionOf(widget, 'cache').querySelector<HTMLElement>(
        '.jp-TrashPanel-sectionEmpty:disabled'
      )!;
      openMenuOn(button);
      const menu = (widget as any)._headerMenu;
      expect(menu.isAttached).toBe(true);

      press(menu.node, 'Escape', { keyCode: 27 });
      expect(menu.isAttached).toBe(false);
      expect(document.activeElement).toBe(sectionHeader(widget, 'cache'));
    });

    it('Escape from the menu of the disabled header trash button focuses the refresh button', async () => {
      const widget = await openAttached({ list: listOf([]) });
      expect(emptyButton(widget).disabled).toBe(true);
      openMenuOn(emptyButton(widget));
      const menu = (widget as any)._headerMenu;
      expect(menu.isAttached).toBe(true);

      press(menu.node, 'Escape', { keyCode: 27 });
      expect(menu.isAttached).toBe(false);
      expect(document.activeElement).toBe(refreshButton(widget));
    });

    it('Show Volumes from the Shift+F10 menu of a section row focuses the main list', async () => {
      showVolumesOn();
      const widget = await openAttached(sourcedRoutes());
      openBand(widget, 'cache');
      const row = sectionRows(widget, 'cache')[0];
      row.focus();
      press(row, 'F10', { shiftKey: true });
      MessageLoop.flush();
      const menu = (widget as any)._sectionMenu;
      expect(menu.isAttached).toBe(true);
      expect(document.activeElement).not.toBe(row);

      choose(menu, 2);
      expect(sections(widget)).toHaveLength(0);
      expect(document.activeElement).toBe(listBox(widget));
    });

    it('Escape from a mouse-opened main row menu focuses the main list and keeps its selection and active row', async () => {
      const widget = await openAttached({
        list: listOf([file('a.txt'), file('b.txt'), file('c.txt')])
      });
      openMenuOn(rows(widget)[rowNames(widget).indexOf('b.txt')]);
      const menu = (widget as any)._contextMenu;
      expect(menu.isAttached).toBe(true);
      const list = listBox(widget);
      expect(document.activeElement).not.toBe(list);
      const selected = selectedNames(widget);
      const active = activeName(widget);

      press(menu.node, 'Escape', { keyCode: 27 });
      expect(menu.isAttached).toBe(false);
      expect(document.activeElement).toBe(list);
      expect(selectedNames(widget)).toEqual(selected);
      expect(activeName(widget)).toBe(active);
      expect(active).toBe('b.txt');
    });

    it('Escape from a mouse-opened section row menu focuses that row', async () => {
      showVolumesOn();
      const widget = await openAttached(sourcedRoutes());
      openBand(widget, 'cache');
      const row = sectionRows(widget, 'cache')[0];
      openMenuOn(row);
      const menu = (widget as any)._sectionMenu;
      expect(menu.isAttached).toBe(true);
      expect(document.activeElement).not.toBe(row);

      press(menu.node, 'Escape', { keyCode: 27 });
      expect(menu.isAttached).toBe(false);
      expect(document.activeElement).toBe(row);
    });

    it('Show Volumes off from a mouse-opened section row menu focuses the main list', async () => {
      showVolumesOn();
      const widget = await openAttached(sourcedRoutes());
      openBand(widget, 'cache');
      openMenuOn(sectionRows(widget, 'cache')[0]);
      const menu = (widget as any)._sectionMenu;
      expect(menu.isAttached).toBe(true);

      choose(menu, 2);
      expect(sections(widget)).toHaveLength(0);
      expect(document.activeElement).toBe(listBox(widget));
    });

    it('Delete from a mouse-opened main row menu leaves the focus in the panel', async () => {
      const routes: Record<string, Route> = {
        list: listOf([file('a.txt'), file('b.txt')]),
        delete: { success: true }
      };
      const widget = await openAttached(routes);
      (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
      openMenuOn(rows(widget)[rowNames(widget).indexOf('a.txt')]);
      const menu = (widget as any)._contextMenu;
      expect(menu.isAttached).toBe(true);

      serve({ ...routes, list: listOf([file('b.txt')]) });
      choose(menu, 1);
      await settle();
      expect(rowNames(widget)).toEqual(['b.txt']);
      expect(widget.node.contains(document.activeElement)).toBe(true);
    });

    it('a toggle leaves a focus outside the panel where it was', async () => {
      showVolumesOn();
      const widget = await openAttached(sourcedRoutes());
      const outside = document.createElement('input');
      document.body.appendChild(outside);
      outside.focus();

      widget.toggleShowVolumes();
      expect(sections(widget)).toHaveLength(0);
      expect(document.activeElement).toBe(outside);
      outside.remove();
    });
  });

  // ACC-SCOPE-101-EMPTY-BINS
  it('names the clean of every source Empty All Bins', async () => {
    const widget = await open(sourcedRoutes());
    expect((widget as any)._commands.label('trash:clean-all')).toBe(
      'Empty All Bins'
    );
  });
});

describe('trash buttons', () => {
  const LOCATION = 'location:/mnt/data/.Trash-1000';
  const LISTING = 'list?source=location%3A%2Fmnt%2Fdata%2F.Trash-1000';

  /** An empty XDG trash and a location trash holding two entries. */
  function locationOnlyRoutes(count = 2): Record<string, Route> {
    return {
      sources: [
        sourceOf('xdg', 0, '0 B'),
        sourceOf(LOCATION, count, count ? '3 KB' : '0 B')
      ],
      list: listOf([]),
      [LISTING]: listOf(
        [file('a.txt'), file('b.txt')].slice(0, count),
        count ? '3 KB' : '0 B'
      )
    };
  }

  /** The sourced routes plus a location trash holding two entries. */
  function bandRoutes(): Record<string, Route> {
    const routes = sourcedRoutes();
    routes.sources = [
      ...(routes.sources as ISource[]),
      sourceOf(LOCATION, 2, '3 KB')
    ];
    routes[LISTING] = listOf([file('a.txt'), file('b.txt')], '3 KB');
    return routes;
  }

  const bandEmpty = (widget: TrashWidget, id: string) =>
    sectionOf(widget, id).querySelector<HTMLButtonElement>(
      '.jp-TrashPanel-sectionEmpty'
    )!;

  const emptyCalls = () =>
    request.mock.calls.filter(call => call[0] === 'empty');

  it.each([
    ['off', false],
    ['on', true]
  ])(
    'shows the header button for a location holding items over an empty XDG trash with Show Volumes %s; accept posts scope all after listing every source',
    async (_, on) => {
      if (on) {
        showVolumesOn();
      }
      const widget = await open(locationOnlyRoutes());
      expect(emptyButton(widget).disabled).toBe(false);

      (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
      serve({
        ...locationOnlyRoutes(),
        empty: {
          success: true,
          deleted_count: 2,
          sources: [
            { id: LOCATION, label: '/mnt/data', deleted_count: 2, errors: [] }
          ]
        }
      });
      emptyButton(widget).click();
      await settle();

      const dialog = (showDialog as jest.Mock).mock.calls[0][0];
      expect(dialog.title).toBe('Empty All Bins');
      expect(dialog.body).toContain('Trash (0 items, 0 B)');
      expect(dialog.body).toContain('/mnt/data (2 items, 3 KB)');
      expect(emptyCalls()).toHaveLength(1);
      expect(JSON.parse(emptyCalls()[0][2].body)).toEqual({ scope: 'all' });
    }
  );

  it('disables the header button once every source holds 0 items', async () => {
    showVolumesOn();
    const widget = await open(locationOnlyRoutes());
    expect(emptyButton(widget).disabled).toBe(false);

    serve(locationOnlyRoutes(0));
    void widget.refresh();
    await settle();
    expect(emptyButton(widget).hidden).toBe(false);
    expect(emptyButton(widget).disabled).toBe(true);
  });

  it('empties one source from its band after a dialog naming it, leaving the fold state and the other sources', async () => {
    showVolumesOn();
    const widget = await openAttached(bandRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const routes = bandRoutes();
    routes.empty = { success: true, deleted_count: 2 };
    serve(routes);

    // The home section is open; the emptied band is folded, as before
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'true'
    );
    for (const id of ['cache', 'home:alice', LOCATION]) {
      expect(sectionHeader(widget, id).getAttribute('aria-expanded')).toBe(
        'false'
      );
    }
    const key = window.localStorage.getItem(COLLAPSED_KEY);

    const button = bandEmpty(widget, LOCATION);
    button.focus();
    press(button, 'Enter');
    click(button);
    await settle();

    const dialogs = (showDialog as jest.Mock).mock.calls.map(call => call[0]);
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].title).toBe('Empty Trash in /mnt/data');
    expect(dialogs[0].body).toContain('/mnt/data (2 items, 3 KB)');
    expect(dialogs[0].body).not.toContain('/home/cache');
    expect(emptyCalls()).toHaveLength(1);
    expect(JSON.parse(emptyCalls()[0][2].body)).toEqual({
      scope: 'source',
      source: LOCATION
    });

    // Neither the click nor Enter changed the fold state, and the reload ran
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'true'
    );
    for (const id of ['cache', 'home:alice', LOCATION]) {
      expect(sectionHeader(widget, id).getAttribute('aria-expanded')).toBe(
        'false'
      );
    }
    expect(window.localStorage.getItem(COLLAPSED_KEY)).toBe(key);
    expect(
      request.mock.calls.filter(call => call[0] === 'sources').length
    ).toBeGreaterThan(1);
    // The other sections keep their rows
    openBand(widget, 'cache');
    expect(sectionRows(widget, 'cache')).toHaveLength(1);
  });

  it('gives the focus to the fold toggle when a keyboard empty disables the band button', async () => {
    showVolumesOn();
    const widget = await openAttached(bandRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const routes = bandRoutes();
    routes.sources = (routes.sources as ISource[]).map(source =>
      source.id === LOCATION ? sourceOf(LOCATION, 0, '0 B') : source
    );
    routes[LISTING] = listOf([]);
    routes.empty = { success: true, deleted_count: 2 };
    serve(routes);

    const button = bandEmpty(widget, LOCATION);
    button.focus();
    press(button, 'Enter');
    click(button);
    await settle();
    expect(button.hidden).toBe(false);
    expect(button.disabled).toBe(true);
    expect(document.activeElement).toBe(sectionHeader(widget, LOCATION));
  });

  it('reports a failed source empty as the cleans report theirs', async () => {
    showVolumesOn();
    const widget = await open(bandRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    const routes = bandRoutes();
    routes.empty = () => Promise.reject(new Error('Unknown trash source'));
    serve(routes);

    click(bandEmpty(widget, LOCATION));
    await settle();
    expect(showErrorMessage).toHaveBeenCalledWith(
      'Empty Trash in /mnt/data Failed',
      'Unknown trash source'
    );
  });

  it('disables the band button of a source holding 0 items and enables it at 1 item', async () => {
    showVolumesOn();
    const routes = bandRoutes();
    routes.sources = [
      sourceOf('xdg', 1, '5 B'),
      sourceOf('cache', 0, '0 B'),
      sourceOf('home:alice', 1, '2 KB')
    ];
    routes['list?source=cache'] = listOf([]);
    const widget = await open(routes);

    expect(bandEmpty(widget, 'cache').hidden).toBe(false);
    expect(bandEmpty(widget, 'cache').disabled).toBe(true);
    expect(bandEmpty(widget, 'cache').title).toBe('Empty Trash in /home/cache');
    expect(bandEmpty(widget, 'home:alice').hidden).toBe(false);
    expect(bandEmpty(widget, 'home:alice').disabled).toBe(false);
  });

  // DEF-PANEL-43-STALE-COUNT
  it.each([
    ['answers', true],
    ['fails', false]
  ])(
    'a delete of the only row of a band that %s sets the band count, its button and the total before /sources answers',
    async (_, ok) => {
      showVolumesOn();
      const routes: Record<string, Route> = {
        sources: [
          { ...sourceOf('xdg', 1, '1.0 KB'), total_bytes: 1024 },
          { ...sourceOf(LOCATION, 2, '3.0 KB'), total_bytes: 3072 }
        ],
        list: {
          ...listOf([{ ...file('a.txt'), size: 1024 }]),
          total_size: 1024
        },
        [LISTING]: listOf([file('b.txt'), file('c.txt')], '3.0 KB'),
        delete: ok
          ? { success: true }
          : () => Promise.reject(new Error('denied'))
      };
      const widget = await open(routes);
      expect(sectionLabel(widget, 'xdg').textContent).toBe(
        'Trash (1 item, 1.0 KB)'
      );
      expect(summary(widget).textContent).toBe('3 items · 4.0 KB');

      const held = deferred<unknown>();
      serve({ ...routes, sources: () => held.promise });
      (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
      await (widget as any)._deleteItems([(widget as any)._items[0]]);
      await settle();
      expect(sectionLabel(widget, 'xdg').textContent).toBe(
        ok ? 'Trash (0 items, 0 B)' : 'Trash (1 item, 1.0 KB)'
      );
      expect(bandEmpty(widget, 'xdg').disabled).toBe(ok);
      expect(summary(widget).textContent).toBe(
        ok ? '2 items · 3.0 KB' : '3 items · 4.0 KB'
      );
      held.resolve(routes.sources);
      await settle();
    }
  );

  // ACC-SCOPE-104-VOLUME-BANDS: the home band button empties the XDG trash alone
  const homeEmpty = (widget: TrashWidget) => bandEmpty(widget, 'xdg');

  /** Band routes whose XDG trash answers empty once the empty has run. */
  function xdgEmptiedRoutes(): Record<string, Route> {
    const routes = bandRoutes();
    routes.sources = (routes.sources as ISource[]).map(source =>
      source.id === 'xdg' ? sourceOf('xdg', 0, '0 B') : source
    );
    routes.list = listOf([]);
    routes.empty = { success: true, deleted_count: 1 };
    return routes;
  }

  it('with Show Volumes on, the home band button posts scope source xdg after a dialog naming the XDG trash', async () => {
    showVolumesOn();
    const widget = await open(bandRoutes());
    const button = homeEmpty(widget);
    expect(button.hidden).toBe(false);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('type')).toBe('button');
    expect(button.title).toBe('Empty Trash in Trash');
    expect(button.querySelector('svg')!.dataset.icon).toBe('trash');
    expect(sectionHeader(widget, 'xdg').nextElementSibling).toBe(button);
    expect(summary(widget).querySelector('button')).toBeNull();

    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    serve(xdgEmptiedRoutes());
    click(button);
    await settle();

    const dialogs = (showDialog as jest.Mock).mock.calls.map(call => call[0]);
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].title).toBe('Empty Trash in Trash');
    expect(dialogs[0].body).toContain('Trash (1 item, 5 B)');
    expect(dialogs[0].body).not.toContain('/home/cache');
    expect(dialogs[0].body).not.toContain('/mnt/data');
    expect(emptyCalls()).toHaveLength(1);
    expect(JSON.parse(emptyCalls()[0][2].body)).toEqual({
      scope: 'source',
      source: 'xdg'
    });
    expect(rows(widget)).toHaveLength(0);
    expect(button.hidden).toBe(false);
    expect(button.disabled).toBe(true);
    expect(veil(widget).hidden).toBe(true);
    // The other trashes keep their rows, reported by their bands
    expect(sectionLabel(widget, LOCATION).textContent).toContain(
      '(2 items, 3 KB)'
    );
  });

  it('disables the home band button at 0 items and has no home band while Show Volumes is off', async () => {
    const homeBand = (widget: TrashWidget) =>
      widget.node.querySelector('[data-source="xdg"]');
    const off = await open(bandRoutes());
    expect(rows(off).length).toBeGreaterThan(0);
    expect(homeBand(off)).toBeNull();

    showVolumesOn();
    const on = await open(bandRoutes());
    expect(homeEmpty(on).hidden).toBe(false);
    serve(bandRoutes());
    await (on as any)._commands.execute('trash:show-volumes');
    expect(homeBand(on)).toBeNull();

    showVolumesOn();
    const empty = await open(xdgEmptiedRoutes());
    expect(homeEmpty(empty).hidden).toBe(false);
    expect(homeEmpty(empty).disabled).toBe(true);
  });

  it('keeps the focus in the panel after a keyboard empty from the home band', async () => {
    showVolumesOn();
    const widget = await openAttached(bandRoutes());
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    serve(xdgEmptiedRoutes());

    const button = homeEmpty(widget);
    button.focus();
    press(button, 'Enter');
    click(button);
    await settle();
    expect(button.disabled).toBe(true);
    // The disabled button hands the focus to its fold toggle, never to the
    // page body
    expect(document.activeElement).toBe(sectionHeader(widget, 'xdg'));
  });

  // ACC-SCOPE-104-VOLUME-BANDS: the home band names the XDG trash, the summary
  // bar keeps the total
  const XDG_LABEL = '~';
  const summaryText = (widget: TrashWidget) =>
    find(widget, '.jp-TrashPanel-summaryText');

  function labelledRoutes(): Record<string, Route> {
    const routes = bandRoutes();
    routes.sources = (routes.sources as ISource[]).map(source =>
      source.id === 'xdg' ? { ...source, label: XDG_LABEL } : source
    );
    return routes;
  }

  it('with Show Volumes on, the home band carries the XDG label, its tooltip names the exact trash folder, and the summary text carries none', async () => {
    showVolumesOn();
    const widget = await open(labelledRoutes());
    expect(summaryText(widget).textContent).toBe('16 items \u00B7 0 B');
    expect(summaryText(widget).children).toHaveLength(0);
    // The band's one-line parts: the label shortens, the count never shrinks
    const band = sectionLabel(widget, 'xdg');
    const label = band.querySelector<HTMLElement>(
      ':scope > .jp-TrashPanel-sectionText'
    )!;
    expect(label.textContent).toBe(XDG_LABEL);
    expect(label.title).toBe('/home/lab/.local/share/Trash');
    expect(
      band.querySelector(':scope > .jp-TrashPanel-sectionCount')!.textContent
    ).toBe(' (1 item, 5 B)');
  });

  it('with Show Volumes off, the summary text is the count and size only, and turning it off drops the total', async () => {
    const off = await open(labelledRoutes());
    expect(summaryText(off).textContent).toBe('5 items \u00B7 0 B');
    expect(summaryText(off).children).toHaveLength(0);

    showVolumesOn();
    const widget = await open(labelledRoutes());
    const text = summaryText(widget);
    expect(text.textContent).toBe('16 items \u00B7 0 B');
    serve(labelledRoutes());
    await (widget as any)._commands.execute('trash:show-volumes');
    await settle();
    expect(text.textContent).toBe('5 items \u00B7 0 B');
    expect(text.children).toHaveLength(0);
  });

  it('keeps the focus in the panel after a keyboard empty from the header button', async () => {
    showVolumesOn();
    const widget = await openAttached(locationOnlyRoutes(1));
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: true } });
    serve({
      ...locationOnlyRoutes(0),
      empty: { success: true, deleted_count: 1, sources: [] }
    });

    const button = emptyButton(widget);
    button.focus();
    press(button, 'Enter');
    click(button);
    await settle();
    expect(button.disabled).toBe(true);
    // The main list is already hidden, so the button hands the focus to the
    // refresh button, never to the page body
    expect(document.activeElement).toBe(refreshButton(widget));
  });

  it('puts the band button beside the fold toggle button, not inside it', async () => {
    showVolumesOn();
    const widget = await open(bandRoutes());
    const header = sectionHeader(widget, 'cache');
    const button = bandEmpty(widget, 'cache');

    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.title).toBe('Empty Trash in /home/cache');
    expect(button.closest('.jp-TrashPanel-sectionHeader')).toBeNull();
    expect(header.contains(button)).toBe(false);
    expect(button.parentElement).toBe(header.parentElement);
    expect(header.nextElementSibling).toBe(button);
    expect(button.querySelector('svg')!.dataset.icon).toBe('trash');
  });

  // DEF-PANEL-41-SECTION-EMPTY: an expanded empty band says Trash is empty
  const emptyLine = (widget: TrashWidget, id: string) =>
    sectionOf(widget, id).querySelector<HTMLElement>('.jp-TrashPanel-empty')!;

  /** Band routes whose /home/cache trash holds 0 items. */
  function emptyCacheRoutes(): Record<string, Route> {
    const routes = bandRoutes();
    routes.sources = (routes.sources as ISource[]).map(source =>
      source.id === 'cache' ? sourceOf('cache', 0, '0 B') : source
    );
    routes['list?source=cache'] = listOf([]);
    return routes;
  }

  it('shows Trash is empty under an expanded band whose trash lists 0 items, and drops it when the trash gains an item', async () => {
    showVolumesOn();
    const widget = await open(emptyCacheRoutes());
    openBand(widget, 'cache');
    const line = emptyLine(widget, 'cache');
    expect(line.hidden).toBe(false);
    expect(line.textContent).toBe('Trash is empty');
    expect(line.previousElementSibling).toBe(sectionList(widget, 'cache'));
    expect(line.parentElement).toBe(sectionEntries(widget, 'cache'));
    expect(emptyLine(widget, 'home:alice').hidden).toBe(true);

    serve(bandRoutes());
    void widget.refresh();
    await settle();
    expect(sectionRows(widget, 'cache')).toHaveLength(1);
    expect(line.hidden).toBe(true);
  });

  it('shows no Trash is empty line under a folded band or while the band listing is pending', async () => {
    const style = document.createElement('style');
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    showVolumesOn();
    const routes = emptyCacheRoutes();
    const pending = deferred<unknown>();
    routes['list?source=cache'] = () => pending.promise;
    const widget = await open(routes);
    // Open while the listing is pending: no line yet
    openBand(widget, 'cache');
    expect(emptyLine(widget, 'cache').hidden).toBe(true);

    pending.resolve(listOf([]));
    await settle();
    expect(emptyLine(widget, 'cache').hidden).toBe(false);

    // A fold hides the line with the entries box, the only content switch
    click(sectionHeader(widget, 'cache'));
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(emptyLine(widget, 'cache').hidden).toBe(false);
    expect(getComputedStyle(sectionEntries(widget, 'cache')).display).toBe(
      'none'
    );
    click(sectionHeader(widget, 'cache'));
    expect(emptyLine(widget, 'cache').hidden).toBe(false);
    expect(getComputedStyle(sectionEntries(widget, 'cache')).display).not.toBe(
      'none'
    );
    style.remove();
  });

  it('shows no Trash is empty line under a band that shows an error', async () => {
    showVolumesOn();
    const failing = emptyCacheRoutes();
    failing['list?source=cache'] = () => Promise.reject(httpError(500));
    const widget = await open(failing);
    expect(sectionLabel(widget, 'cache').textContent).toContain('HTTP 500');
    expect(emptyLine(widget, 'cache').hidden).toBe(true);

    const unreadable = emptyCacheRoutes();
    unreadable.sources = (unreadable.sources as ISource[]).map(source =>
      source.id === 'cache'
        ? sourceOf('cache', 0, '0 B', 'Permission denied')
        : source
    );
    const denied = await open(unreadable);
    expect(sectionLabel(denied, 'cache').textContent).toContain(
      'Permission denied'
    );
    expect(emptyLine(denied, 'cache').hidden).toBe(true);
  });
});

// ACC-SCOPE-104-VOLUME-BANDS: with Show Volumes on, the summary bar totals
// every trash and the home band ~ folds the main list
describe('home band', () => {
  const LOCATION = 'location:/mnt/data/.Trash-1000';

  /** The home trash holding two entries and a location trash holding three. */
  function homeRoutes(): Record<string, Route> {
    return {
      sources: [
        { ...sourceOf('xdg', 2, '2.0 KB'), label: '~', total_bytes: 2048 },
        { ...sourceOf(LOCATION, 3, '1.0 KB'), total_bytes: 1024 }
      ],
      list: listOf([file('a.txt'), file('b.txt')], '2.0 KB'),
      'list?source=location%3A%2Fmnt%2Fdata%2F.Trash-1000': listOf(
        [file('c.txt'), file('d.txt'), file('e.txt')],
        '1.0 KB'
      )
    };
  }

  it('with Show Volumes on, the summary bar totals every trash with no trash button, and the home band shows ~, its count and an enabled trash button', async () => {
    showVolumesOn();
    const widget = await open(homeRoutes());

    expect(summary(widget).textContent).toBe('5 items \u00B7 3.0 KB');
    expect(summary(widget).querySelector('button')).toBeNull();

    // The column is the summary bar's next sibling; the home section is its
    // first child, and the breadcrumb lives in the home entries box
    const home = sectionOf(widget, 'xdg');
    expect(summary(widget).nextElementSibling).toBe(column(widget));
    expect(column(widget).firstElementChild).toBe(home);
    expect(homeEntries(widget).contains(breadcrumb(widget))).toBe(true);
    expect(sectionLabel(widget, 'xdg').textContent).toBe('~ (2 items, 2.0 KB)');
    const button = home.querySelector<HTMLButtonElement>(
      '.jp-TrashPanel-sectionEmpty'
    )!;
    expect(button.disabled).toBe(false);
    expect(button.title).toBe('Empty Trash in ~');
    // Its rows are the main list's, shown once
    expect(rowNames(widget).sort()).toEqual(['a.txt', 'b.txt']);
    openBand(widget, LOCATION);
    expect(sectionRows(widget, LOCATION)).toHaveLength(3);
  });

  it('folding the home band hides the column header and the main list and saves xdg as folded; a reload keeps it folded', async () => {
    const style = document.createElement('style');
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    showVolumesOn();
    const widget = await open(homeRoutes());
    // The home entries box is the switch: its collapsed class hides the
    // breadcrumb, the sort headers and the main list together
    expect(getComputedStyle(homeEntries(widget)).display).not.toBe('none');

    click(sectionHeader(widget, 'xdg'));
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(getComputedStyle(homeEntries(widget)).display).toBe('none');
    expect(sectionOf(widget, 'xdg').classList).toContain('jp-mod-collapsed');
    expect(homeEntries(widget).style.display).toBe('');
    // The other bands stay on screen, folded
    expect(sectionOf(widget, 'xdg').nextElementSibling).toBe(
      sectionOf(widget, LOCATION)
    );
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toContain(
      'xdg'
    );

    const again = await open(homeRoutes());
    expect(sectionHeader(again, 'xdg').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(getComputedStyle(homeEntries(again)).display).toBe('none');

    click(sectionHeader(again, 'xdg'));
    expect(getComputedStyle(homeEntries(again)).display).not.toBe('none');
    expect(rowNames(again).sort()).toEqual(['a.txt', 'b.txt']);
    style.remove();
  });

  // DEF-PANEL-41-SECTION-EMPTY, home half: the main list's empty line
  it('shows Trash is empty under the expanded home band of an empty home trash, and none while it is folded', async () => {
    const style = document.createElement('style');
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    showVolumesOn();
    const routes = homeRoutes();
    routes.sources = [
      { ...sourceOf('xdg', 0, '0 B'), label: '~' },
      (routes.sources as ISource[])[1]
    ];
    routes.list = listOf([]);
    const widget = await open(routes);
    const line = homeEntries(widget).querySelector<HTMLElement>(
      '.jp-TrashPanel-empty'
    )!;
    expect(line.textContent).toBe('Trash is empty');
    expect(line.style.display).toBe('');
    expect(getComputedStyle(homeEntries(widget)).display).not.toBe('none');

    click(sectionHeader(widget, 'xdg'));
    expect(line.style.display).toBe('');
    expect(getComputedStyle(homeEntries(widget)).display).toBe('none');
    click(sectionHeader(widget, 'xdg'));
    expect(line.style.display).toBe('');
    expect(getComputedStyle(homeEntries(widget)).display).not.toBe('none');
    style.remove();
  });

  it('builds the home band alone, with no list or Trash is empty line of its own', async () => {
    showVolumesOn();
    const widget = await open(homeRoutes());

    const home = sectionOf(widget, 'xdg');
    expect(home.children).toHaveLength(2);
    expect(home.firstElementChild!.className).toBe('jp-TrashPanel-sectionBand');
    expect(home.lastElementChild!.className).toBe(
      'jp-TrashPanel-sectionEntries'
    );
    // Its rows are the main list and its empty line, both moved in, so no
    // detached list or line is held either
    expect(homeEntries(widget).contains(listBox(widget))).toBe(true);
    expect(
      homeEntries(widget).querySelectorAll('.jp-TrashPanel-empty')
    ).toHaveLength(1);
    const parts = (widget as any)._sectionParts.get('xdg');
    expect(parts.section).toBe(home);
    expect(parts).not.toHaveProperty('list');
    expect(parts).not.toHaveProperty('none');
    // A location band keeps the list it shows
    expect(
      sectionOf(widget, LOCATION).querySelector('.jp-TrashPanel-sectionList')
    ).toBe((widget as any)._sectionParts.get(LOCATION).list);
  });

  it('with Show Volumes off, there is no home band and the summary bar reads the merged count as before, even with the home band saved folded', async () => {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(['xdg']));
    const widget = await open(homeRoutes());

    expect(widget.node.querySelector('[data-source="xdg"]')).toBeNull();
    expect(sections(widget)).toHaveLength(0);
    expect(summary(widget).nextElementSibling).toBe(breadcrumb(widget));
    expect(summary(widget).textContent).toBe('5 items \u00B7 0 B');
    expect(summary(widget).querySelector('button')).toBeNull();
    expect(listBox(widget).style.display).toBe('block');
    expect(rowNames(widget).sort()).toEqual([
      'a.txt',
      'b.txt',
      'c.txt',
      'd.txt',
      'e.txt'
    ]);
  });
});

describe('harmonica controller', () => {
  /** Measure every band at 21px and the open entries box, as a browser would. */
  function measureLayout(
    widget: TrashWidget,
    openId: string,
    values: { base: number; content: number; column?: number }
  ): void {
    for (const section of sections(widget)) {
      measure(section.firstElementChild as HTMLElement, { offsetHeight: 21 });
    }
    measure(column(widget), { clientHeight: values.column ?? 400 });
    measure(sectionEntries(widget, openId), {
      offsetHeight: values.base,
      scrollHeight: values.content
    });
  }

  it('opens one section at a time: a band click folds the previous', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    openBand(widget, 'cache');
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(sectionOf(widget, 'xdg').classList).toContain('jp-mod-collapsed');

    openBand(widget, 'xdg');
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'cache',
      'home:alice'
    ]);
  });

  it('derives the open section from the collapsed key and normalises the key', async () => {
    // A key written before the refinement leaves several sections open: the
    // first in source order opens and the rest count as folded
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(['home:alice']));
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(
      sectionHeader(widget, 'home:alice').getAttribute('aria-expanded')
    ).toBe('false');
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'cache',
      'home:alice'
    ]);

    // A key naming every source folds every section
    window.localStorage.setItem(
      COLLAPSED_KEY,
      JSON.stringify(['xdg', 'cache', 'home:alice'])
    );
    const folded = await open(sourcedRoutes());
    for (const id of ['xdg', 'cache', 'home:alice']) {
      expect(sectionHeader(folded, id).getAttribute('aria-expanded')).toBe(
        'false'
      );
    }
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'xdg',
      'cache',
      'home:alice'
    ]);
  });

  it('stacks a short open section: the next band follows and no cap applies', async () => {
    const style = document.createElement('style');
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    showVolumesOn();
    const widget = await openAttached(sourcedRoutes());
    const home = sectionOf(widget, 'xdg');
    const cache = sectionOf(widget, 'cache');
    const computed = {
      columnDisplay: getComputedStyle(column(widget)).display,
      columnMaxHeight: getComputedStyle(column(widget)).maxHeight,
      openShrink: getComputedStyle(home).flexShrink,
      foldedShrink: getComputedStyle(cache).flexShrink,
      openOverflow: getComputedStyle(homeEntries(widget)).overflow
    };
    style.remove();

    // The open section is the only shrinkable item; the bands keep 0 shrink
    expect(computed.columnDisplay).toBe('flex');
    expect(computed.columnMaxHeight).not.toBe('40%');
    expect(computed.openShrink).toBe('1');
    expect(computed.foldedShrink).toBe('0');
    expect(computed.openOverflow).toBe('hidden auto');
    // The next band follows the open section in source order
    expect(home.nextElementSibling).toBe(cache);
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'false'
    );
  });

  it('a column shorter than its twelve bands scrolls them in short mode', async () => {
    const style = document.createElement('style');
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    showVolumesOn();
    const sources = Array.from({ length: 12 }, (_, index) =>
      sourceOf(`home:s${index}`, 0, '0 B')
    );
    const routes: Record<string, Route> = {
      sources,
      list: listOf([])
    };
    for (const source of sources) {
      routes[`list?source=${encodeURIComponent(source.id)}`] = listOf([]);
    }
    const widget = await openAttached(routes);
    // Twelve 21px bands and their section borders exceed the 200px column
    for (const section of sections(widget)) {
      measure(section, { offsetHeight: 21 });
      measure(
        section.querySelector<HTMLElement>('.jp-TrashPanel-sectionEntries')!,
        { offsetHeight: 0 }
      );
    }
    measure(column(widget), { clientHeight: 200 });
    (widget as any)._updateShort();

    expect(column(widget).classList).toContain('jp-mod-short');
    expect(getComputedStyle(column(widget)).overflowY).toBe('auto');
    const open = sections(widget).find(
      section => !section.classList.contains('jp-mod-collapsed')
    )!;
    expect(getComputedStyle(open).flexShrink).toBe('0');
    // The wheel keeps the browser's native scroll instead of folding
    expect(wheel(widget, 100).defaultPrevented).toBe(false);

    // A column that holds the bands is not short
    measure(column(widget), { clientHeight: 300 });
    (widget as any)._updateShort();
    expect(column(widget).classList).not.toContain('jp-mod-short');
    style.remove();
  });

  it('a wheel at the open list end pulls the next entries box in by max(3px, delta/4)', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 200 });
    scrollAt(homeEntries(widget), 0, 200);

    const event = wheel(widget, 100);
    expect(event.defaultPrevented).toBe(true);
    expect(homeEntries(widget).style.height).toBe('175px');
    expect(sectionEntries(widget, 'cache').style.height).toBe('25px');
    expect(sectionEntries(widget, 'cache').classList).toContain(
      'jp-mod-animating'
    );
    // The entering band previews without claiming its section is open
    expect(sectionOf(widget, 'cache').classList).not.toContain(
      'jp-mod-collapsed'
    );
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'false'
    );
    // The prefetched rows are revealed by the same class removal, and the
    // inert box keeps them out of the tab order through the preview
    expect(sectionRows(widget, 'cache')).toHaveLength(1);
    expect(sectionEntries(widget, 'cache').hasAttribute('inert')).toBe(true);

    // A 12px notch adds its 3px floor on top of the pull on screen
    wheel(widget, 12);
    expect(sectionEntries(widget, 'cache').style.height).toBe('28px');
  });

  it('a direction change clears the opposite preview before the new stretch', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    openBand(widget, 'cache');
    measureLayout(widget, 'cache', { base: 200, content: 200 });
    scrollAt(sectionEntries(widget, 'cache'), 0, 200);

    // Down previews the next section, home:alice, and pins the shrunken
    // cache list to its bottom
    wheel(widget, 100);
    expect(sectionEntries(widget, 'home:alice').style.height).toBe('25px');
    expect(sectionEntries(widget, 'cache').style.height).toBe('175px');
    expect(sectionEntries(widget, 'cache').scrollTop).toBe(25);

    // The shrunken list can scroll back up: this notch drops the preview
    wheel(widget, -25);
    expect(sectionEntries(widget, 'home:alice').style.height).toBe('');
    expect(sectionEntries(widget, 'home:alice').classList).not.toContain(
      'jp-mod-animating'
    );
    expect(sectionEntries(widget, 'cache').style.height).toBe('');
    expect(sectionEntries(widget, 'cache').scrollTop).toBe(0);

    // At its top, the next up notch previews the previous section, home
    wheel(widget, -100);
    expect(homeEntries(widget).style.height).toBe('25px');
    expect(sectionEntries(widget, 'cache').style.height).toBe('175px');
  });

  it('the wheel event that reaches the give length folds both boxes over 400ms and swaps the open id', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 200 });
    scrollAt(homeEntries(widget), 0, 200);
    // The entering content reads 0 while its section is folded, as a browser
    // hides the box; jsdom needs the conditional stub because it has no layout
    scrollAt(sectionEntries(widget, 'cache'), 0, 150);
    Object.defineProperty(sectionEntries(widget, 'cache'), 'scrollHeight', {
      configurable: true,
      get: () =>
        sectionOf(widget, 'cache').classList.contains('jp-mod-collapsed')
          ? 0
          : 150
    });

    // One notch reaches the 48px give, so the fold measures the entering
    // content only after _paintPull reveals its box
    const give = wheel(widget, 200);
    expect(give.defaultPrevented).toBe(true);

    // The fold runs from the heights on screen
    await jest.advanceTimersByTimeAsync(200);
    const leaving = Number.parseFloat(homeEntries(widget).style.height);
    const entering = Number.parseFloat(
      sectionEntries(widget, 'cache').style.height
    );
    expect(leaving).toBeGreaterThan(0);
    expect(leaving).toBeLessThan(156);
    expect(entering).toBeGreaterThan(48);
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'false'
    );

    // The ease-out approaches the 150px entering target; a measure taken
    // before _paintPull reveals the box would read 0 and fail this assertion
    await jest.advanceTimersByTimeAsync(150);
    expect(
      Number.parseFloat(sectionEntries(widget, 'cache').style.height)
    ).toBeGreaterThanOrEqual(140);

    await jest.advanceTimersByTimeAsync(400);
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(homeEntries(widget).style.height).toBe('');
    expect(sectionEntries(widget, 'cache').style.height).toBe('');
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'xdg',
      'home:alice'
    ]);
  });

  it('pins a long open list to its bottom through the pull so the give fires', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 500 });
    scrollAt(homeEntries(widget), 300, 500);

    // Down leaves the open list at its end: the bottom pins to the height
    wheel(widget, 100);
    expect(homeEntries(widget).style.height).toBe('175px');
    expect(homeEntries(widget).scrollTop).toBe(325);
    expect(sectionEntries(widget, 'cache').style.height).toBe('25px');

    // Still at the end, so the next notch reaches the give and folds
    wheel(widget, 100);
    expect(sectionEntries(widget, 'cache').style.height).toBe('48px');
    await jest.advanceTimersByTimeAsync(600);
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(homeEntries(widget).style.height).toBe('');
  });

  it('wheel events during the fold are ignored', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 200 });
    scrollAt(homeEntries(widget), 0, 200);

    wheel(widget, 100);
    wheel(widget, 100);
    await jest.advanceTimersByTimeAsync(50);

    const during = wheel(widget, 100);
    expect(during.defaultPrevented).toBe(true);

    await jest.advanceTimersByTimeAsync(500);
    // The fold crossed one section; the alice band never opened
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(
      sectionHeader(widget, 'home:alice').getAttribute('aria-expanded')
    ).toBe('false');
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'xdg',
      'home:alice'
    ]);
  });

  it('the first wheel after the fold acts on the new section', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 200 });
    scrollAt(homeEntries(widget), 0, 200);
    wheel(widget, 100);
    wheel(widget, 100);
    await jest.advanceTimersByTimeAsync(600);
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );

    // The cache list is longer than its box, so the first wheel scrolls it
    scrollAt(sectionEntries(widget, 'cache'), 0, 400);
    measure(sectionEntries(widget, 'cache'), { offsetHeight: 200 });
    const event = wheel(widget, 100);
    expect(event.defaultPrevented).toBe(true);
    expect(sectionEntries(widget, 'cache').scrollTop).toBe(100);
    // The folded leaving list rests pinned at its end
    expect(homeEntries(widget).scrollTop).toBe(200);
  });

  it('a base under 88px halves the give length', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 60, content: 60 });
    scrollAt(homeEntries(widget), 0, 60);

    wheel(widget, 100);
    expect(homeEntries(widget).style.height).toBe('35px');
    expect(sectionEntries(widget, 'cache').style.height).toBe('25px');
    // The next notch reaches the 30px give length and folds at once
    wheel(widget, 100);
    expect(sectionEntries(widget, 'cache').style.height).toBe('30px');
    await jest.advanceTimersByTimeAsync(600);
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('the wheel passes through while the open entries box can scroll', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 400 });
    scrollAt(homeEntries(widget), 50, 400);

    // Over the scroller the browser scrolls it; the gesture does not pull
    const inside = wheel(widget, 100, homeEntries(widget));
    expect(inside.defaultPrevented).toBe(false);
    expect(homeEntries(widget).style.height).toBe('');
    // Elsewhere in the panel the same wheel scrolls the open list by hand
    const outside = wheel(widget, 100);
    expect(outside.defaultPrevented).toBe(true);
    expect(homeEntries(widget).scrollTop).toBe(150);
  });

  it('keeps the sub-pixel remainder of a forwarded wheel', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 400 });
    // A browser writes scrollTop in whole pixels and drops the fraction
    let top = 100;
    Object.defineProperty(homeEntries(widget), 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (next: number) => {
        top = Math.trunc(next);
      }
    });

    for (let index = 0; index < 10; index += 1) {
      expect(wheel(widget, 0.4).defaultPrevented).toBe(true);
    }
    expect(homeEntries(widget).scrollTop).toBe(104);
  });

  it('a band click during the fold ends it and applies the click', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 200 });
    scrollAt(homeEntries(widget), 0, 200);
    wheel(widget, 100);
    wheel(widget, 100);
    await jest.advanceTimersByTimeAsync(100);

    // The leaving band's click opens it again on top of the fold's end state
    openBand(widget, 'xdg');
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(homeEntries(widget).style.height).toBe('');
    expect(sectionEntries(widget, 'cache').style.height).toBe('');
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'cache',
      'home:alice'
    ]);

    // The cancelled fold leaves no frame that could reopen the cache
    await jest.advanceTimersByTimeAsync(600);
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('a filter or a listing arriving mid-fold ends the fold at its end state', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 200 });
    scrollAt(homeEntries(widget), 0, 200);
    wheel(widget, 100);
    wheel(widget, 100);
    await jest.advanceTimersByTimeAsync(100);

    // A filter render aborts the fold and keeps the entering section open
    click(find<HTMLButtonElement>(widget, 'button[title="Filter trash"]'));
    const input = find<HTMLInputElement>(widget, '.jp-TrashPanel-filterInput');
    input.value = 'cache';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(homeEntries(widget).style.height).toBe('');
    expect(sectionEntries(widget, 'cache').style.height).toBe('');
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'xdg',
      'home:alice'
    ]);
  });

  it('an abort mid-fold into home leaves its list and chrome shown', async () => {
    const style = document.createElement('style');
    style.textContent = jest
      .requireActual('fs')
      .readFileSync('style/base.css', 'utf8');
    document.head.appendChild(style);
    showVolumesOn();
    const held = deferred<unknown>();
    const routes = sourcedRoutes();
    routes['list?source=cache'] = () => held.promise;
    const widget = await open(routes);
    openBand(widget, 'cache');
    measureLayout(widget, 'cache', { base: 200, content: 0 });
    scrollAt(sectionEntries(widget, 'cache'), 0, 0);

    // Two upward notches reach the 48px give and fold into the home section
    wheel(widget, -100);
    wheel(widget, -100);
    await jest.advanceTimersByTimeAsync(100);

    // The held cache listing answers mid-fold: the abort lands on home, with
    // its list and chrome shown rather than blanked by the old second switch
    held.resolve(listOf([file('cache.bin')], '40 MB'));
    await settle();

    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(homeEntries(widget).style.height).toBe('');
    expect(getComputedStyle(homeEntries(widget)).display).not.toBe('none');
    expect(listBox(widget).style.display).toBe('block');
    expect(rowNames(widget)).toEqual(['one.txt']);
    style.remove();
  });

  it('a listing arriving mid-fold ends the fold at its end state', async () => {
    showVolumesOn();
    const held = deferred<unknown>();
    const routes = sourcedRoutes();
    routes['list?source=home%3Aalice'] = () => held.promise;
    const widget = await open(routes);
    measureLayout(widget, 'xdg', { base: 200, content: 200 });
    scrollAt(homeEntries(widget), 0, 200);
    wheel(widget, 100);
    wheel(widget, 100);
    await jest.advanceTimersByTimeAsync(100);

    // The held listing answers mid-fold: the fold lands on cache, painted
    held.resolve(listOf([file('alice.txt')], '2 KB'));
    await settle();

    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(sectionHeader(widget, 'xdg').getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(sectionOf(widget, 'cache').classList).not.toContain(
      'jp-mod-collapsed'
    );
    expect(sectionOf(widget, 'xdg').classList).toContain('jp-mod-collapsed');
    expect(homeEntries(widget).style.height).toBe('');
    expect(sectionEntries(widget, 'cache').style.height).toBe('');
  });

  it('Show Volumes off mid-fold clears the controller and restores the off layout', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    measureLayout(widget, 'xdg', { base: 200, content: 200 });
    scrollAt(homeEntries(widget), 0, 200);
    wheel(widget, 100);
    wheel(widget, 100);
    await jest.advanceTimersByTimeAsync(100);

    widget.toggleShowVolumes();
    expect(sections(widget)).toHaveLength(0);
    expect(widget.node.classList).not.toContain('jp-mod-bands');
    expect(summary(widget).nextElementSibling).toBe(breadcrumb(widget));
    expect(breadcrumb(widget).parentElement).toBe(widget.node);
    expect(listBox(widget).parentElement).toBe(widget.node);
    await jest.advanceTimersByTimeAsync(600);
    expect(sections(widget)).toHaveLength(0);
  });

  it('with every section folded the wheel does nothing and a band click opens a section', async () => {
    window.localStorage.setItem(
      COLLAPSED_KEY,
      JSON.stringify(['xdg', 'cache', 'home:alice'])
    );
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    for (const id of ['xdg', 'cache', 'home:alice']) {
      expect(sectionHeader(widget, id).getAttribute('aria-expanded')).toBe(
        'false'
      );
    }
    measureLayout(widget, 'xdg', { base: 200, content: 200 });

    const event = wheel(widget, 100);
    expect(event.defaultPrevented).toBe(false);
    expect(homeEntries(widget).style.height).toBe('');

    openBand(widget, 'cache');
    expect(sectionHeader(widget, 'cache').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY)!)).toEqual([
      'xdg',
      'home:alice'
    ]);
  });
});

// DEF-PANEL-49-ROW-TIP: the row tooltip names the trash that holds the row and
// that trash's exact folder. DEF-PANEL-50-TIP-LOCALE: its date follows the browser.
describe('row tooltip', () => {
  const lastLine = (row: HTMLElement): string => {
    const lines = row.title.split('\n');
    return lines[lines.length - 1];
  };

  // DEF-PANEL-49-ROW-TIP
  it('names the exact trash folder on a merged row of another source', async () => {
    const widget = await open({
      sources: [
        sourceOf('xdg', 1, '5 B'),
        { ...sourceOf('cache', 1, '1 KB'), location: '/mnt/data/.Trash-1000' }
      ],
      list: listOf([file('one.txt')], '5 B'),
      'list?source=cache': listOf([file('cache.bin')], '1 KB')
    });

    const row = rows(widget)[rowNames(widget).indexOf('cache.bin')];
    expect(row.dataset.source).toBe('cache');
    expect(lastLine(row)).toBe('Trash: /mnt/data/.Trash-1000');
  });

  // DEF-PANEL-49-ROW-TIP
  it('names the XDG trash on a merged XDG row', async () => {
    const widget = await open({
      sources: [
        { ...sourceOf('xdg', 1, '5 B'), label: 'HOME' },
        sourceOf('cache', 1, '1 KB')
      ],
      list: listOf([file('one.txt')], '5 B'),
      'list?source=cache': listOf([file('cache.bin')], '1 KB')
    });

    const row = rows(widget)[rowNames(widget).indexOf('one.txt')];
    expect(row.dataset.source).toBeUndefined();
    expect(lastLine(row)).toBe('Trash: /home/lab/.local/share/Trash');
  });

  // DEF-PANEL-49-ROW-TIP
  it('names the section trash on a band row before any right-click', async () => {
    showVolumesOn();
    const widget = await open(sourcedRoutes());
    openBand(widget, 'cache');

    const row = sectionRows(widget, 'cache')[0];
    expect(lastLine(row)).toBe('Trash: /home/cache');
  });

  // DEF-PANEL-49-ROW-TIP
  it('adds the line to rows drawn before the sources answer', async () => {
    showVolumesOn();
    const held = deferred<unknown>();
    const widget = await open({
      sources: () => held.promise,
      list: listOf([file('one.txt')])
    });

    const before = rows(widget)[0];
    expect(before.title.split('\n')).toHaveLength(4);
    expect(before.title).not.toContain('Trash: ');

    held.resolve([
      { ...sourceOf('xdg', 1, '5 B'), label: 'HOME' },
      sourceOf('cache', 1, '1 KB')
    ]);
    await settle();

    const after = rows(widget)[0];
    expect(after.title.split('\n')).toHaveLength(5);
    expect(lastLine(after)).toBe('Trash: /home/lab/.local/share/Trash');
  });

  // DEF-PANEL-49-ROW-TIP
  it('adds the line to rows of a folder opened before the sources answer', async () => {
    const held = deferred<unknown>();
    const widget = await open({
      sources: () => held.promise,
      list: listOf([folder('a')]),
      'list?path=a': listOf([file('one.txt', 'a')])
    });

    expect(rowNames(widget)[0]).toBe('a');
    doubleClick(rows(widget)[0]);
    await settle();

    const before = rows(widget)[0];
    expect(before.title.split('\n')).toHaveLength(4);
    expect(before.title).not.toContain('Trash: ');

    held.resolve([{ ...sourceOf('xdg', 1, '5 B'), label: 'HOME' }]);
    await settle();

    const after = rows(widget)[0];
    expect(after.title.split('\n')).toHaveLength(5);
    expect(lastLine(after)).toBe('Trash: /home/lab/.local/share/Trash');
  });

  // DEF-PANEL-50-TIP-LOCALE
  it('formats the Deleted line in the browser locale', async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'language');
    Object.defineProperty(navigator, 'language', {
      configurable: true,
      value: 'pl-PL'
    });
    try {
      const deleted = '2024-01-14T09:00:00';
      const widget = await open({
        list: listOf([{ ...file('one.txt'), deletion_date: deleted }])
      });

      const line = rows(widget)[0]
        .title.split('\n')
        .find(text => text.startsWith('Deleted: '))!;
      expect(line).toBe(
        `Deleted: ${new Date(deleted).toLocaleString('pl-PL')}`
      );
    } finally {
      if (original === undefined) {
        delete (navigator as any).language;
      } else {
        Object.defineProperty(navigator, 'language', original);
      }
    }
  });
});
