'use strict';

// 단축키 도움말 page: help.js의 HELP_MODAL_DATA를 Jenkins page의 '?' 도움말과 같은 내용으로 보여준다.
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

document.getElementById('helpTitle').textContent = HELP_MODAL_DATA.title;
document.getElementById('helpSubtitle').textContent = HELP_MODAL_DATA.subtitle;

const columns = document.getElementById('helpColumns');
for (const column of HELP_MODAL_DATA.columns) {
  const col = el('div');
  for (const section of column.sections) {
    const box = el('section');
    box.append(el('h2', '', section.title));
    const table = el('table');
    for (const shortcut of section.shortcuts) {
      const row = table.insertRow();
      row.insertCell().append(el('kbd', '', shortcut.key));
      row.insertCell().textContent = shortcut.description;
    }
    box.append(table);
    col.append(box);
  }
  columns.append(col);
}
