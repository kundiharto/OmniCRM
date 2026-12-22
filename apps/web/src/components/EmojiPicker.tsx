import { useEffect, useMemo, useRef, useState } from 'react';

/** Pemilih emoji ringan (tanpa dependensi). Kata kunci pencarian dalam Bahasa Indonesia + Inggris. */
const CATEGORIES: { id: string; label: string; icon: string; items: string }[] = [
  { id: 'smileys', label: 'Senyum & orang', icon: '😀', items: '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 ☺️ 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😮‍💨 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾' },
  { id: 'gestures', label: 'Gerakan tangan', icon: '👍', items: '👋 🤚 🖐️ ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 🖕 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 🦾 👀 👁️ 👅 👄 🧠 🫶 🙇 🙋 🙆 🙅 🤷 🤦 💁 🧏' },
  { id: 'hearts', label: 'Hati & simbol', icon: '❤️', items: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ☮️ ✝️ ☪️ 🕉️ ✡️ 🔯 ☯️ ✅ ☑️ ✔️ ❌ ❎ ➕ ➖ ✖️ ➗ ‼️ ⁉️ ❓ ❔ ❕ ❗ 💯 🔥 ✨ ⭐ 🌟 💫 ⚡ 💥 💢 💤 💦 💨 🎉 🎊 🔔 📣 📢 💬 💭 🆗 🆕 🆓 🔝 ⏰ ⌛ ⏳ 📌 📍 🔗 ⚠️ 🚫 ⛔ 🔞' },
  { id: 'animals', label: 'Hewan & alam', icon: '🐱', items: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🐺 🐗 🐴 🦄 🐝 🐛 🦋 🐌 🐞 🐢 🐍 🦎 🐙 🦑 🦐 🦀 🐠 🐟 🐬 🐳 🐋 🦈 🐊 🐅 🐆 🦓 🐘 🦒 🐪 🐫 🐄 🐎 🐖 🐑 🐐 🐕 🐈 🌵 🎄 🌲 🌳 🌴 🌱 🌿 ☘️ 🍀 🍁 🍂 🍃 🌺 🌻 🌹 🥀 🌷 🌼 🌸 💐 🌞 🌝 🌛 🌙 ⭐ ☀️ ⛅ ☁️ 🌧️ ⛈️ 🌈 ❄️ ☃️ 🌊' },
  { id: 'food', label: 'Makanan & minuman', icon: '🍔', items: '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥦 🥬 🥒 🌶️ 🌽 🥕 🧄 🧅 🥔 🍠 🥐 🍞 🥖 🧀 🥚 🍳 🥞 🧇 🥓 🥩 🍗 🍖 🌭 🍔 🍟 🍕 🥪 🌮 🌯 🥗 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🍤 🍙 🍚 🍘 🍥 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 🥛 ☕ 🍵 🧃 🥤 🧋 🍶 🍺 🍷 🥂 🧊' },
  { id: 'activity', label: 'Aktivitas & perjalanan', icon: '⚽', items: '⚽ 🏀 🏈 ⚾ 🎾 🏐 🏉 🎱 🏓 🏸 🥅 ⛳ 🏹 🎣 🥊 🥋 🎽 ⛸️ 🎿 🏆 🥇 🥈 🥉 🏅 🎖️ 🎗️ 🎫 🎟️ 🎪 🎭 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🎷 🎺 🎸 🎻 🎲 🎯 🎳 🎮 🧩 🚗 🚕 🚙 🚌 🏎️ 🚓 🚑 🚒 🚚 🚛 🛵 🏍️ 🚲 🛴 ✈️ 🚀 🚁 🚢 ⛵ 🚤 🏠 🏡 🏢 🏬 🏥 🏦 🏨 🏪 🏫 🕌 ⛪ 🗼 🗽 🏖️ 🏝️ ⛰️ 🗺️' },
  { id: 'objects', label: 'Benda & belanja', icon: '📦', items: '📱 💻 ⌨️ 🖥️ 🖨️ 🖱️ 💽 💾 📷 📸 📹 🎥 📞 ☎️ 📺 📻 ⏱️ ⏲️ 🕰️ 💡 🔦 🕯️ 💸 💵 💴 💶 💷 💰 💳 🧾 💎 ⚖️ 🔧 🔨 🛠️ 🔩 ⚙️ 🧰 🧲 🔫 💣 🔪 🛡️ 🚬 🏺 🔮 💈 🧪 🌡️ 🧹 🧺 🧻 🚽 🛁 🧼 🧴 🛎️ 🔑 🗝️ 🚪 🛋️ 🛏️ 🧸 🖼️ 🛍️ 🛒 🎁 🎈 🎀 🪄 ✉️ 📩 📨 📧 💌 📦 🏷️ 📪 📬 📮 📜 📃 📄 📑 📊 📈 📉 🗒️ 📆 📅 🗓️ 📇 📋 📁 📂 📰 📓 📔 📒 📕 📗 📘 📙 📚 📖 🔖 📎 🖇️ 📐 📏 ✂️ 🖊️ 🖋️ ✒️ 🖌️ 🖍️ 📝 ✏️ 🔍 🔎 🔒 🔓 👕 👖 👗 👘 👙 👚 👛 👜 👝 🎒 👞 👟 👠 👡 👢 👑 👒 🎩 🎓 🧢 💄 💍 👓 🕶️' },
  { id: 'flags', label: 'Bendera', icon: '🇮🇩', items: '🇮🇩 🇲🇾 🇸🇬 🇹🇭 🇵🇭 🇻🇳 🇯🇵 🇰🇷 🇨🇳 🇮🇳 🇸🇦 🇦🇪 🇹🇷 🇬🇧 🇺🇸 🇦🇺 🇩🇪 🇫🇷 🇳🇱 🇮🇹 🇪🇸 🏳️ 🏴 🏁 🚩 🏳️‍🌈' },
];

const KEYWORDS: Record<string, string> = {
  '😀': 'senyum smile happy senang', '😂': 'tertawa ketawa lol laugh', '🤣': 'ngakak tertawa', '😊': 'senyum malu blush', '😍': 'cinta suka love', '🥰': 'sayang love',
  '😘': 'cium kiss', '😉': 'kedip wink', '😎': 'keren cool', '🤔': 'mikir think hmm', '😢': 'sedih nangis cry', '😭': 'nangis menangis sedih', '😡': 'marah angry',
  '😱': 'kaget takut shock', '🥳': 'pesta party ulang tahun', '😴': 'tidur sleep', '🙏': 'terima kasih tolong mohon please thanks doa', '👍': 'oke ok setuju like jempol bagus',
  '👎': 'tidak dislike', '👋': 'halo hai bye dadah', '👏': 'tepuk tangan selamat clap', '🙌': 'hore yay', '💪': 'semangat kuat strong', '🤝': 'sepakat deal salaman',
  '❤️': 'hati cinta love merah', '🔥': 'api hot keren mantap', '✨': 'kilau sparkle', '🎉': 'selamat pesta perayaan party', '🎂': 'ulang tahun kue birthday', '🎁': 'hadiah kado gift',
  '✅': 'ceklis selesai oke done', '❌': 'salah tidak batal', '⚠️': 'peringatan awas warning', '💯': 'seratus sempurna', '💰': 'uang duit money', '💸': 'uang bayar money',
  '💳': 'kartu bayar card', '🛒': 'keranjang belanja cart', '🛍️': 'belanja shopping', '📦': 'paket kirim package', '🚚': 'kirim truk ongkir delivery', '📍': 'lokasi alamat pin',
  '📞': 'telepon call', '📱': 'hp handphone', '⏰': 'jam alarm waktu', '📅': 'tanggal kalender jadwal', '🏠': 'rumah home', '☕': 'kopi coffee', '🍔': 'burger makan',
  '😅': 'hehe keringat', '🤗': 'peluk hug', '🫶': 'cinta love tangan', '🥺': 'mohon memelas please', '😋': 'enak yummy lezat', '😇': 'malaikat baik', '🤭': 'ups malu',
};

const RECENT_KEY = 'omni:recent-emoji';
const recent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
  } catch {
    return [];
  }
};
export function rememberEmoji(e: string) {
  localStorage.setItem(RECENT_KEY, JSON.stringify([e, ...recent().filter((x) => x !== e)].slice(0, 24)));
}

export function EmojiPicker({ onPick, onClose, className = '' }: { onPick: (emoji: string) => void; onClose: () => void; className?: string }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState(recent().length ? 'recent' : 'smileys');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    setTimeout(() => document.addEventListener('mousedown', h));
    document.addEventListener('keydown', k);
    return () => (document.removeEventListener('mousedown', h), document.removeEventListener('keydown', k));
  }, [onClose]);

  const list = useMemo(() => {
    if (q.trim()) {
      const s = q.trim().toLowerCase();
      const all = CATEGORIES.flatMap((c) => c.items.split(' ').map((e) => ({ e, c: c.label.toLowerCase() })));
      return all.filter(({ e, c }) => (KEYWORDS[e] ?? '').includes(s) || c.includes(s) || e === s).map((x) => x.e);
    }
    if (cat === 'recent') return recent();
    return CATEGORIES.find((c) => c.id === cat)?.items.split(' ') ?? [];
  }, [q, cat]);

  const pick = (e: string) => {
    rememberEmoji(e);
    onPick(e);
  };

  return (
    <div ref={ref} className={`z-30 w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-white p-2 shadow-xl ring-1 ring-slate-200 ${className}`}>
      <input autoFocus className="input mb-2 py-1.5 text-sm" placeholder="Cari emoji (mis. terima kasih, hadiah)…" value={q} onChange={(e) => setQ(e.target.value)} />
      {!q && (
        <div className="mb-1 flex gap-0.5 border-b border-slate-100 pb-1">
          <button title="Sering dipakai" onClick={() => setCat('recent')} className={`flex-1 rounded-md py-1 text-base ${cat === 'recent' ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}>🕘</button>
          {CATEGORIES.map((c) => (
            <button key={c.id} title={c.label} onClick={() => setCat(c.id)} className={`flex-1 rounded-md py-1 text-base ${cat === c.id ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}>{c.icon}</button>
          ))}
        </div>
      )}
      <div className="scroll-thin grid h-52 grid-cols-8 content-start gap-0.5 overflow-y-auto">
        {list.map((e, i) => (
          <button key={`${e}-${i}`} onClick={() => pick(e)} className="rounded-md p-1 text-xl leading-none hover:bg-slate-100" title={KEYWORDS[e] ?? ''}>{e}</button>
        ))}
        {!list.length && <p className="col-span-8 p-4 text-center text-xs text-slate-400">{cat === 'recent' && !q ? 'Belum ada emoji yang dipakai' : 'Tidak ditemukan'}</p>}
      </div>
    </div>
  );
}
