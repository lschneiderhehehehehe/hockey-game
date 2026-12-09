import { jsxRenderer } from 'hono/jsx-renderer'

// Bump this whenever game.js or style.css change so browsers fetch the new files
const ASSET_VERSION = '10';

const importMap = JSON.stringify({
  imports: {
    three: 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js',
  },
})

export const renderer = jsxRenderer(({ children }) => {
  return (
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>First-Person Hockey</title>
        <link href={`/static/style.css?v=${ASSET_VERSION}`} rel="stylesheet" />
        <script type="importmap" dangerouslySetInnerHTML={{ __html: importMap }} />
      </head>
      <body>
        {children}
        <script type="module" src={`/static/game.js?v=${ASSET_VERSION}`}></script>
      </body>
    </html>
  )
})
