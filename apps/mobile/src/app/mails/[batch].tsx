import { Redirect, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';

import { uuidParam } from '../../navigation/params';
import { openMailAlerts } from '../../state/mailAlerts';

/**
 * The link `murphy://mails/<batch>` (#444, spec de Gmail, « Parcours Maestro »): opens the
 * important mails of a batch as the touch on their notification does — the conversation of the
 * batch, and Murphy's turn there unless it is written (`openMailAlerts`). Nothing is drawn: the
 * screen goes back at once to the one it came over, or to the opening screen for an app opened by
 * the link, and the conversation opens over it once the server has answered. A link may come from
 * anywhere: a batch is only ever an identifier of the server, anything else opens nothing.
 */
export default function MailBatchLink() {
  const { batch } = useLocalSearchParams<{ batch: string }>();
  const batchId = uuidParam(batch);
  const navigation = useNavigation();
  // Without a screen to go back to (the app opened by the link): the opening screen.
  const [home, setHome] = useState(false);

  useEffect(() => {
    if (batchId !== undefined) void openMailAlerts(batchId);
  }, [batchId]);

  // Once focused, the navigation holds this screen over the one it came over: back there.
  useFocusEffect(
    useCallback(() => {
      if (navigation.canGoBack()) navigation.goBack();
      else setHome(true);
    }, [navigation]),
  );

  return home ? <Redirect href="/" /> : null;
}
