const seed = [
  ['Printer paper', 0, 5],
  ['Shipping boxes', 6, 10],
  ['Cleaning supplies', 2, 5],
  ['Coffee beans', 12, 5],
  ['Packing tape', 8, 5],
  ['Work gloves', 4, 10],
  ['Label rolls', 3, 5],
  ['Storage bins', 18, 5],
  ['USB cables', 5, 5],
  ['Hand sanitizer', 0, 5],
  ['Ink cartridges', 0, 5],
  ['Notebooks', 0, 5],
].map(([name, current, goal]) => ({
  name,
  current,
  goal,
  group: '',
}));

const storageKey = 'inventory-management-items';
const legacyStorageKey = 'maison-cakes';
const groupSelectCanvas = document.createElement('canvas');
const groupSelectContext = groupSelectCanvas.getContext('2d');
const remote =
  typeof google !== 'undefined' &&
  google.script &&
  google.script.run;

const $ = id => document.getElementById(id);

let data = seed;
let busy = false;
let editingName = null;
let sortColumn = 'status';
let sortDirection = 1;
let selectedGroupKey;

const safe = value =>
  String(value).replace(
    /[&<>"']/g,
    character =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[character])
  );

const fitGroupSelect = () => {
  const select = $('groupSelect');
  const option = select.selectedOptions[0];

  if (!option || !groupSelectContext) {
    select.style.width = 'auto';
    return;
  }

  const style = getComputedStyle(select);
  groupSelectContext.font = style.font;
  const horizontalSpace =
    parseFloat(style.paddingLeft) +
    parseFloat(style.paddingRight) +
    parseFloat(style.borderLeftWidth) +
    parseFloat(style.borderRightWidth);
  const textWidth = groupSelectContext.measureText(option.textContent).width;
  select.style.width = `${Math.ceil(textWidth + horizontalSpace)}px`;
};

const order = item => Math.max(0, item.goal - item.current);
const stockStatus = item =>
  order(item)
    ? item.current
      ? 'Low'
      : 'Out'
    : 'Good';
const stockStatusPriority = {
  Out: 0,
  Low: 1,
  Good: 2,
};
const valid = value =>
  Number.isSafeInteger(value) && value >= 0;
const normalizeItems = items =>
  items.map(item => ({
    ...item,
    group: typeof item.group === 'string' ? item.group : '',
  }));
const sortComparators = {
  name: (a, b) =>
    a.name.localeCompare(b.name, undefined, {
      sensitivity: 'base',
      numeric: true,
    }),
  current: (a, b) => a.current - b.current,
  order: (a, b) => order(a) - order(b),
  status: (a, b) =>
    stockStatusPriority[stockStatus(a)] -
    stockStatusPriority[stockStatus(b)],
};

function notice(message) {
  $('notice').textContent = message;
}

function renderItem(item) {
  const status = stockStatus(item);
  const statusClass = order(item)
    ? item.current
      ? 'low'
      : 'empty'
    : '';
  const cardStatusClass = statusClass || 'met';

  return `
    <tr
      data-i="${item.index}"
      class="status-${cardStatusClass}"
      tabindex="0"
      aria-label="Edit ${safe(item.name)}"
      ${busy ? 'aria-disabled="true"' : ''}
    >
      <td class="item-cell">
        <div class="item-cell-content">
          <span class="item-copy">${safe(item.name)}</span>
          <span class="pill ${statusClass}" role="img" aria-label="${safe(status)}">
            ${status}
          </span>
        </div>
      </td>
      <td class="num-col" data-label="On hand">
        <div class="qty">
          <input
            aria-label="On hand"
            type="number"
            min="0"
            step="1"
            data-i="${item.index}"
            data-field="current"
            value="${item.current}"
            ${busy ? 'disabled' : ''}
          >
        </div>
      </td>
      <td class="num-col" data-label="To order">
        <span class="order-value">${order(item) || '—'}</span>
      </td>
    </tr>
  `;
}

function render() {
  const scrollContainer = $('rows').closest('.scroll');
  const scrollPosition = {
    x: window.scrollX,
    y: window.scrollY,
    left: scrollContainer ? scrollContainer.scrollLeft : 0,
    top: scrollContainer ? scrollContainer.scrollTop : 0,
  };

  const query = $('search').value.toLowerCase();

  const rows = data
    .map((item, index) => ({ ...item, index }))
    .filter(item => item.name.toLowerCase().includes(query));
  const groups = new Map();

  rows.forEach(item => {
    const name = item.group.trim() || 'Ungrouped';
    const key = name.toLocaleLowerCase();
    const group = groups.get(key) || { key, name, items: [] };
    group.items.push(item);
    groups.set(key, group);
  });

  const sortedGroups = [...groups.values()].sort((a, b) => {
    const aUngrouped = a.name.toLocaleLowerCase() === 'ungrouped';
    const bUngrouped = b.name.toLocaleLowerCase() === 'ungrouped';

    if (aUngrouped !== bUngrouped) {
      return aUngrouped ? 1 : -1;
    }

    return a.name.localeCompare(b.name, undefined, {
      sensitivity: 'base',
      numeric: true,
    });
  });

  if (selectedGroupKey === undefined && sortedGroups.length) {
    selectedGroupKey = sortedGroups[0].key;
  } else if (
    selectedGroupKey !== undefined &&
    sortedGroups.length &&
    !sortedGroups.some(group => group.key === selectedGroupKey)
  ) {
    selectedGroupKey = sortedGroups[0].key;
  }

  const selectedGroup = sortedGroups.find(
    group => group.key === selectedGroupKey
  );
  if (selectedGroup) {
    selectedGroup.items.sort((a, b) => {
    if (!sortColumn) {
      return a.index - b.index;
    }

    return (
      sortComparators[sortColumn](a, b) * sortDirection ||
      a.index - b.index
    );
    });
  }

  $('groupSelect').innerHTML =
    sortedGroups
    .map(
      group =>
        `<option value="${safe(group.key)}">${safe(group.name)}</option>`
    )
    .join('');
  $('groupSelect').disabled = sortedGroups.length === 0;
  $('groupSelector').hidden = sortedGroups.length === 0;
  $('inventoryTable').hidden = sortedGroups.length === 0;
  $('emptyState').hidden = sortedGroups.length > 0;
  if (selectedGroup) {
    $('groupSelect').value = selectedGroup.key;
  }
  fitGroupSelect();

  $('rows').innerHTML = selectedGroup
    ? selectedGroup.items.map(renderItem).join('')
    : '';

  const groupOptions = [
    ...new Set(
      data
        .map(item => item.group.trim())
        .filter(Boolean)
    ),
  ].sort((a, b) =>
    a.localeCompare(b, undefined, {
      sensitivity: 'base',
      numeric: true,
    })
  );
  $('groupOptions').innerHTML = groupOptions
    .map(group => `<option value="${safe(group)}"></option>`)
    .join('');

  $('rows')
    .closest('table')
    .querySelectorAll('thead th')
    .forEach(header => {
      const sortButtons = [
        ...header.querySelectorAll('button[data-sort]'),
      ];
      const sortedButton = sortButtons.find(
        button => button.dataset.sort === sortColumn
      );
      header.setAttribute(
        'aria-sort',
        sortedButton
          ? sortDirection === 1
            ? 'ascending'
            : 'descending'
          : 'none'
      );
      sortButtons.forEach(button => {
        button.querySelector('.sort-indicator').textContent =
          button === sortedButton
            ? sortDirection === 1
              ? '▲'
              : '▼'
            : '';
      });
    });

  $('add').disabled = busy;

  if (scrollContainer) {
    scrollContainer.scrollLeft = scrollPosition.left;
    scrollContainer.scrollTop = scrollPosition.top;
  }

  window.scrollTo(scrollPosition.x, scrollPosition.y);
}

function fail(error) {
  busy = false;
  notice(`Could not sync: ${error.message}`);
  render();
}

function sync() {
  if (remote) {
    busy = true;
    render();

    google.script.run
      .withSuccessHandler(values => {
        data = normalizeItems(values);
        busy = false;
        notice('● Connected to Google Sheets');
        render();
      })
      .withFailureHandler(fail)
      .getInventory();
  } else {
    try {
      const saved =
        localStorage.getItem(storageKey) ||
        localStorage.getItem(legacyStorageKey);
      data = saved ? normalizeItems(JSON.parse(saved)) : seed;
    } catch {
      // Keep the seed data if browser storage is unavailable.
    }

    render();
  }
}

function mutate(action) {
  if (busy) {
    return;
  }

  if (remote) {
    busy = true;
    render();

    google.script.run
      .withSuccessHandler(values => {
        const savedItems = normalizeItems(values);
        if (action.type === 'add') {
          const addedIndex = savedItems.findIndex(
            item => item.name === action.name
          );
          data =
            addedIndex < 0
              ? savedItems
              : [
                  savedItems[addedIndex],
                  ...savedItems.filter((_, index) => index !== addedIndex),
                ];
        } else {
          data = savedItems;
        }
        busy = false;
        notice('● Saved to Google Sheets');
        render();
      })
      .withFailureHandler(fail)
      .updateInventory(action);
  } else {
    if (action.type === 'add') {
      data.unshift({
        name: action.name,
        current: action.current,
        goal: action.goal,
        group: action.group,
      });
    } else if (action.type === 'edit') {
      const item = data.find(entry => entry.name === action.oldName);
      item.name = action.name;
      item.current = action.current;
      item.goal = action.goal;
      item.group = action.group;
    } else if (action.type === 'delete') {
      data = data.filter(entry => entry.name !== action.name);
    } else {
      const item = data.find(
        entry => entry.name === action.name
      );

      item[action.field] = action.value;
    }

    try {
      localStorage.setItem(storageKey, JSON.stringify(data));
    } catch {
      notice(
        'Browser storage unavailable; changes are temporary.'
      );
    }

    render();
  }
}

function editItem(index) {
  if (busy) {
    return;
  }

  const item = data[index];
  editingName = item.name;
  $('itemName').value = item.name;
  $('newItem').elements.current.value = item.current;
  $('newItem').elements.goal.value = item.goal;
  $('itemGroup').value = item.group || '';
  $('modalTitle').textContent = 'Edit inventory item';
  $('modalDescription').textContent =
    'Update the item name, group, on-hand quantity, or goal.';
  $('modalError').textContent = '';
  $('saveItem').textContent = 'Save changes';
  $('deleteItem').hidden = false;
  $('modal').showModal();
  $('itemName').select();
}

$('rows').onclick = event => {
  if (event.target.closest('button, input, select, a')) {
    return;
  }

  const row = event.target.closest('tr[data-i]');
  if (row) {
    editItem(+row.dataset.i);
  }
};

$('rows').onkeydown = event => {
  if (
    event.target.matches('tr[data-i]') &&
    (event.key === 'Enter' || event.key === ' ')
  ) {
    event.preventDefault();
    editItem(+event.target.dataset.i);
  }
};

$('rows').onchange = event => {
  const input = event.target;

  if (input.dataset.field) {
    const value = +input.value;

    if (input.value === '' || !valid(value)) {
      render();
      return;
    }

    mutate({
      type: 'set',
      name: data[+input.dataset.i].name,
      field: input.dataset.field,
      value,
    });
  }
};

$('search').oninput = render;
$('groupSelect').onchange = event => {
  selectedGroupKey = event.target.value;
  render();
};
window.addEventListener('resize', fitGroupSelect);
$('rows')
  .closest('table')
  .querySelector('thead').onclick = event => {
  const button = event.target.closest('button[data-sort]');

  if (!button) {
    return;
  }

  if (sortColumn === button.dataset.sort) {
    sortDirection *= -1;
  } else {
    sortColumn = button.dataset.sort;
    sortDirection = 1;
  }

  render();
};
$('add').onclick = () => {
  editingName = null;
  $('newItem').reset();
  $('modalTitle').textContent = 'Add inventory item';
  $('modalDescription').textContent =
    'Add an item, its group, on-hand quantity, and goal.';
  $('modalError').textContent = '';
  $('saveItem').textContent = 'Add item';
  $('deleteItem').hidden = true;
  $('modal').showModal();
  $('itemName').focus();
};
$('cancel').onclick = () => {
  editingName = null;
  $('modalError').textContent = '';
  $('modal').close();
};
$('deleteItem').onclick = () => {
  if (window.confirm(`Delete "${editingName}" from inventory?`)) {
    mutate({ type: 'delete', name: editingName });
    editingName = null;
    $('modal').close();
  }
};

$('newItem').onsubmit = event => {
  event.preventDefault();

  const formData = new FormData(event.target);
  const name = formData.get('name').trim();
  const current = +formData.get('current');
  const goal = +formData.get('goal');
  const group = formData.get('group').trim();

  if (!name || !valid(current) || !valid(goal)) {
    return;
  }

  const duplicate = data.some(
    item =>
      item.name.toLowerCase() === name.toLowerCase() &&
      item.name.toLowerCase() !== editingName?.toLowerCase()
  );

  if (duplicate) {
    $('modalError').textContent =
      'An item with that name already exists.';
    $('itemName').focus();
    return;
  }

  mutate(
    editingName
      ? {
          type: 'edit',
          oldName: editingName,
          name,
          current,
          goal,
          group,
        }
      : { type: 'add', name, current, goal, group }
  );

  $('modal').close();
  event.target.reset();
  $('modalError').textContent = '';
  editingName = null;
  $('deleteItem').hidden = true;
};

sync();
