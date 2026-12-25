import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Krikbuzz Live',
    short_name: 'Krikbuzz',
    description: 'Live cricket scores, commentary, predictions and chat.',
    start_url: '/match/demo',
    display: 'standalone',
    background_color: '#f1f4f3',
    theme_color: '#ffffff',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
  };
}
