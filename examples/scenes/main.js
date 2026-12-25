// Sorry holy vibecode. Temporary routing thing, will fix later

{
  const params = new URLSearchParams(location.search);
  const scene = params.get('scene') || 'canonical_balls';
  const directory = new URL('scenes/', document.baseURI);
  const valid = (name) => /^[\w-]+$/.test(name) && name !== 'main';
  const notFound = () => {
    document.querySelector('main').textContent = 'Scene not found';
  };

  if (valid(scene)) {
    const script = document.createElement('script');
    script.src = new URL(`${scene}.js`, directory);
    script.onerror = notFound;
    document.head.append(script);
  } else {
    notFound();
  }

  // Load the sketch independently so direct links also work without directory listings.
  async function listScenes() {
    const response = await fetch(directory);
    if (!response.ok) return;
    const index = new DOMParser().parseFromString(
      await response.text(),
      'text/html',
    );
    const names = new Set();
    for (const link of index.querySelectorAll('a[href]')) {
      const url = new URL(link.getAttribute('href'), directory);
      if (!url.href.startsWith(directory.href) || !url.pathname.endsWith('.js'))
        continue;
      const name = url.pathname.slice(directory.pathname.length, -3);
      if (valid(name)) names.add(name);
    }
    const list = document.getElementById('scenes');
    for (const name of [...names].sort()) {
      params.set('scene', name);
      const link = document.createElement('a');
      link.href = `?${params}`;
      link.textContent = name;
      list.appendChild(document.createElement('li')).append(link);
    }
  }
  listScenes().catch(console.warn);
}
