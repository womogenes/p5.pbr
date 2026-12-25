{
  const scene = new URLSearchParams(location.search).get('scene') || 'knight';

  if (['knight', 'orbit', 'spheres', 'glass', 'canonical_balls'].includes(scene)) {
    const script = document.createElement('script');
    script.src = `scenes/${scene}.js`;
    document.head.append(script);
  } else {
    document.body.textContent = 'Not found';
  }
}
