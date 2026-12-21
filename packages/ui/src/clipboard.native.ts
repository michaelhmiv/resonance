/**
 * Native clipboard & system share sheet wrapper (`expo-clipboard` + RN `Share`).
 */

import { Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(text);
    return true;
  } catch {
    return false;
  }
}

export async function shareTextNative(text: string, title?: string): Promise<boolean> {
  try {
    const res = await Share.share({ message: text, title });
    return res.action !== Share.dismissedAction;
  } catch {
    return false;
  }
}
