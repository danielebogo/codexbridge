const repository = 'danielebogo/codexbridge';
const releasesURL = `https://github.com/${repository}/releases`;
const refreshInterval = 15 * 60 * 1000;

function applyRelease(release) {
  const tag = release.tag_name;
  if (release.draft || release.prerelease || !/^v?\d+\.\d+\.\d+$/.test(tag) ||
      release.html_url !== `${releasesURL}/tag/${tag}`) {
    throw new Error('Expected a published CodexBridge release with a numeric version.');
  }

  // GitHub can expose the new tag before the installer finishes uploading.
  const filename = `Codex.Bridge-${tag.replace(/^v/, '')}-arm64.dmg`;
  const dmg = release.assets.find(asset =>
    asset.state === 'uploaded' && asset.name === filename &&
    asset.browser_download_url === `${releasesURL}/download/${tag}/${filename}`
  );
  if (!dmg) throw new Error(`No uploaded Apple Silicon DMG found for ${tag}.`);

  const version = document.querySelector('[data-release]');
  version.textContent = tag;
  version.href = release.html_url;
  for (const link of document.querySelectorAll('[data-download]')) {
    link.href = dmg.browser_download_url;
  }
}

async function refreshRelease() {
  if (document.hidden) {
    document.addEventListener('visibilitychange', refreshRelease, { once: true });
    return;
  }

  try {
    const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
      credentials: 'omit',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`);
    applyRelease(await response.json());
  } catch (error) {
    console.warn('CodexBridge kept the existing download links. Retrying in 15 minutes.', error);
  }
  setTimeout(refreshRelease, refreshInterval);
}

refreshRelease();
