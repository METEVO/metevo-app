import React from 'react';
import { Text, View } from 'react-native';

import { useTheme } from '../../design/ThemeContext';
import { CHECK_WORDS_IN_PERSON_HINT, contactCheckWords } from '../../services/metevo/contactCheckWords';
import { isValidNodePubkey } from '../../services/metevo/contacts';

/** The six words both people compare face-to-face before trusting a contact.
 * The short in-person hint is shown unless the screen already explains it. */
export function ContactCheckWords({ nodePubkey, showHint = true }: { nodePubkey: string; showHint?: boolean }) {
  const theme = useTheme();
  if (!isValidNodePubkey(nodePubkey)) return null;
  const words = contactCheckWords(nodePubkey);
  return (
    <View>
      <Text
        style={[theme.typography.caption, { color: theme.colors.text }]}
        accessibilityLabel={`Check words: ${words.join(', ')}`}
      >
        Check words: <Text style={{ fontWeight: '700' }}>{words.join(' · ')}</Text>
      </Text>
      {showHint && <Text style={theme.typography.caption}>{CHECK_WORDS_IN_PERSON_HINT}</Text>}
    </View>
  );
}
