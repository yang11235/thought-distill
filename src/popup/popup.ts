import { SelectionStorage } from '../content/core/storage';

const storage = new SelectionStorage();

function setText(id: string, value: string): void {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

async function render(): Promise<void> {
  const conversations = await storage.listAll();

  const saved = conversations.filter((conversation) => conversation.items.length > 0);
  let items = 0;
  let annotations = 0;
  for (const conversation of saved) {
    items += conversation.items.length;
    annotations += conversation.items.filter((item) => item.annotation.trim().length > 0).length;
  }

  setText('stat-conversations', String(saved.length));
  setText('stat-items', String(items));
  setText('stat-annotations', String(annotations));

  const recent = document.getElementById('recent');
  if (!recent) return;
  recent.textContent = '';

  const withItems = [...saved].sort((a, b) => b.updated_at - a.updated_at).slice(0, 4);

  if (withItems.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'recent-empty';
    empty.textContent = '暂无记录，去对话页勾选几段试试。';
    recent.appendChild(empty);
    return;
  }

  for (const conversation of withItems) {
    const row = document.createElement('div');
    row.className = 'recent-item';

    const tag = document.createElement('span');
    tag.className = 'recent-tag';
    tag.textContent = conversation.platform === 'chatgpt' ? 'ChatGPT' : 'Gemini';

    const title = document.createElement('span');
    title.className = 'recent-title';
    title.textContent = conversation.title || '未命名对话';
    title.title = conversation.title || '未命名对话';

    const count = document.createElement('span');
    count.className = 'recent-count';
    count.textContent = `${conversation.items.length} 段`;

    row.append(tag, title, count);
    recent.appendChild(row);
  }
}

void render();
