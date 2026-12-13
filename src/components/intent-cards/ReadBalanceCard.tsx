import React from 'react';
import { Text, View } from 'react-native';

import { ASSET } from '../../config/asset';
import { ENV } from '../../config/env';
import { useThemedStyles } from '../../design/ThemeContext';
import { useWalletSession } from '../../hooks/useWalletSession';
import { describeChannel, formatSats, formatUsdmBalance } from '../../utils/balanceFormat';
import { ActionButton } from '../ui/ActionButton';
import type { IntentCardProps } from './IntentCard';
import { makeSummaryCardStyles } from './summaryCardStyles';

/**
 * Balance details: what the wallet holds and whether the stablecoin can move yet.
 * The spoken answer is composed separately from the same live values
 * (voice/replies.ts); this card only shows them.
 */
export function ReadBalanceCard({ onClearIntent }: IntentCardProps) {
  const styles = useThemedStyles(makeSummaryCardStyles);
  const { wallet, connection } = useWalletSession();
  const demo = ENV.EXPO_PUBLIC_WALLET_MODE === 'mock';
  const usdm = formatUsdmBalance(wallet?.balanceUsdmBaseUnits ?? null);
  const sats = formatSats(wallet?.btcSpendableSat ?? null);
  const { label: channel, notes } = describeChannel(wallet, connection, demo);

  return (
    <View style={styles.panel}>
      <View style={styles.content}>
        <Text style={styles.title}>Balances</Text>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>Dollars ({ASSET.displayLabel})</Text>
          <Text style={styles.value}>{usdm}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>Bitcoin</Text>
          <Text style={styles.value}>{sats}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>{ASSET.displayLabel} channel</Text>
          <Text style={styles.value}>{channel}</Text>
        </View>
        {notes.map((note) => (
          <Text key={note} style={styles.caption}>
            {note}
          </Text>
        ))}
      </View>
      <ActionButton label="Done" variant="primary" onPress={() => onClearIntent?.()} />
    </View>
  );
}
