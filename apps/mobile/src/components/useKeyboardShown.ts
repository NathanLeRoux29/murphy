import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/** The keyboard events that KeyboardAvoidingView itself follows, on each platform. */
const KEYBOARD_EVENTS =
  Platform.OS === 'ios'
    ? (['keyboardWillShow', 'keyboardWillHide'] as const)
    : (['keyboardDidShow', 'keyboardDidHide'] as const);

/** Whether the keyboard is open, in step with KeyboardAvoidingView. */
export function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const [showEvent, hideEvent] = KEYBOARD_EVENTS;
    const subscriptions = [
      Keyboard.addListener(showEvent, () => {
        setShown(true);
      }),
      Keyboard.addListener(hideEvent, () => {
        setShown(false);
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, []);
  return shown;
}
