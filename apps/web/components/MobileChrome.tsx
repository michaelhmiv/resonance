/**
 * MobileChrome — wraps authenticated page content with a persistent
 * mobile bottom tab bar.
 *
 * On desktop, this component renders children only (the tab bar is hidden
 * by the bottom-tab-bar media query). On mobile, it adds bottom padding
 * to the content so it clears the fixed tab bar, and mounts the bar.
 *
 * The reading-view's bottom chrome has z-index 300, this bar is z 250,
 * so the reading chrome sits above the tab bar on /word routes.
 */

'use client';

import { type ReactNode } from 'react';
import { BottomTabBar } from './BottomTabBar';

export function MobileChrome({ children }: { children: ReactNode }) {
  return (
    <div className="resonance-mobile-chrome">
      {children}
      <div className="resonance-mobile-tab-bar">
        <BottomTabBar />
      </div>
    </div>
  );
}
