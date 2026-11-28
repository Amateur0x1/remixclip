import type { Metadata } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { AppProviders } from '@/components/AppProviders';
import { zhCN } from '@/i18n/locales/zh-CN';
// The --chat-* theme seam for the chat atom layer (the remixclip version of OD's
// ChatRoot.module.css); it must take effect before the component CSS outside globals, so it goes
// first.
import '../src/components/chat/primitives/chat-tokens.css';
import './globals.css';

/*
 * metadata is decided by a server component and, with static export, can only take one fixed
 * value: here it uses the dictionary's canonical locale (zh-CN). The runtime document.title is
 * rewritten by I18nProvider in the current locale —— we won't turn layout into dynamic rendering
 * just for one title line.
 */
export const metadata: Metadata = {
  title: zhCN['app.metadata.title'],
  description: zhCN['app.metadata.description'],
  icons: { icon: '/remixclip-logo.svg' },
};

const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('remixclip:theme')||'dark';var d=t==='dark'||(t==='system'&&!window.matchMedia('(prefers-color-scheme: light)').matches);document.documentElement.classList.toggle('dark',d);document.documentElement.style.colorScheme=d?'dark':'light';}catch(e){document.documentElement.classList.add('dark');}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // lang & dark class keep static defaults; ThemeProvider / I18nProvider sync client state once mounted.
    <html lang="zh-CN" className="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      {/* The Electron shell injects remixclip-electron-macos into body after page load (to hide
          the native title bar styling); this is an intentional client-side difference that React
          does not need to correct during hydration. */}
      <body className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
