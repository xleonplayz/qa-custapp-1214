import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

type Item = { id: number; text: string; created_at: string };

function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [text, setText] = useState('');

  const load = () => fetch('/api/items').then((r) => r.json()).then((body) => setItems(body.items));
  useEffect(() => { load(); }, []);

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    await fetch('/api/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    setText('');
    load();
  };

  return (
    <main>
      <h1>custapp items</h1>
      <form onSubmit={add}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="New item" />
        <button type="submit">Add</button>
      </form>
      <ul>{items.map((item) => <li key={item.id}>{item.text}</li>)}</ul>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
