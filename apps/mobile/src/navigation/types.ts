import type { NavigatorScreenParams } from '@react-navigation/native';

export type TabParamList = {
  Journal:
    | {
        filterPersonId?: string;
        focusSegmentId?: string;
        shortcutAction?: 'write_today' | 'record_voice' | 'search';
        shortcutNonce?: number;
      }
    | undefined;
  Word: { bookId?: string; chapter?: number; verse?: number; passageId?: number } | undefined;
  Patterns: undefined;
};

export type RootStackParamList = {
  Tabs: NavigatorScreenParams<TabParamList> | undefined;
  Settings: undefined;
};
