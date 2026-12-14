import React from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';

import { ASSET, baseUnitsToWhole } from '../../config/asset';
import { metevoDesignTokens } from '../../design/designTokens';
import { MetevoTheme, useThemedStyles } from '../../design/ThemeContext';
import { useKaleidoSwap } from '../../hooks/useKaleidoSwap';
import { layout, scale } from '../styles';
import { ActionButton } from '../ui/ActionButton';
import { IntentCardProps } from './IntentCard';

function amountText(raw: number): string {
  return baseUnitsToWhole(raw).toFixed(ASSET.precision);
}

export function KaleidoSwapCard({ onClearIntent }: IntentCardProps) {
  const { flow, state, enabled } = useKaleidoSwap();
  const styles = useThemedStyles(makeStyles);
  const busy = ['quoting', 'authorizing', 'executing'].includes(state.stage);
  return (
    <ScrollView contentContainerStyle={styles.canvas} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>Swap sats for {ASSET.displayLabel}</Text>
      <Text style={styles.body}>Pay with sats over Lightning.</Text>
      {!enabled && <Text style={styles.notice}>Swap is not enabled on this build.</Text>}
      {state.stage === 'entry' && (
        <>
          <Text style={styles.body}>Sats to swap</Text>
          <TextInput
            style={styles.amountInput}
            value={state.amountSats}
            keyboardType="number-pad"
            accessibilityLabel="Sats to swap"
            editable={enabled}
            onChangeText={(text) => flow.setAmount(text)}
          />
          <ActionButton
            label="Review quote"
            variant="primary"
            disabled={!enabled}
            onPress={() => void flow.review()}
          />
        </>
      )}
      {state.quote !== null && (
        <View style={styles.header}>
          <Text style={styles.value}>You pay: {state.quote.paySats} sats</Text>
          <Text style={styles.value}>
            You receive: {amountText(state.quote.assetAmount)} {ASSET.displayLabel}
          </Text>
          <Text style={styles.body}>
            Rate: {(state.quote.paySats / baseUnitsToWhole(state.quote.assetAmount)).toFixed(2)} sats per{' '}
            {ASSET.displayLabel}
          </Text>
          {state.quote.feeAssetAmount !== null && (
            <Text style={styles.caption}>
              Maker fee: {amountText(state.quote.feeAssetAmount)} {ASSET.displayLabel}
            </Text>
          )}
          {state.quote.paySats > state.quote.sats && (
            <Text style={styles.caption}>
              Node swap fee: {state.quote.paySats - state.quote.sats} sats
            </Text>
          )}
          <Text style={styles.caption}>
            Quote expires: {new Date(state.quote.expiresAt).toLocaleTimeString('en-GB')}
          </Text>
        </View>
      )}
      {state.note !== null && (
        <Text accessibilityLiveRegion="polite" style={styles.body}>
          {state.note}
        </Text>
      )}
      {state.stage === 'review' && (
        <View style={styles.actions}>
          <ActionButton label="Back" variant="outlined" onPress={() => flow.edit()} grow />
          <ActionButton
            label="Confirm swap"
            variant="primary"
            disabled={!enabled}
            onPress={() => void flow.confirm()}
            grow
          />
        </View>
      )}
      {busy && (
        <Text accessibilityLiveRegion="polite" style={styles.body}>
          {state.stage === 'quoting'
            ? 'Getting your quote…'
            : state.stage === 'authorizing'
              ? 'Waiting for confirmation…'
              : 'Executing the swap…'}
        </Text>
      )}
      {state.stage === 'pending' && (
        <View style={styles.actions}>
          {state.init !== null && (
            <ActionButton label="Check swap" variant="primary" onPress={() => void flow.resume()} grow />
          )}
          {state.canAbandon && (
            <ActionButton label="Abandon swap" variant="outlined" onPress={() => void flow.abandon()} grow />
          )}
        </View>
      )}
      {state.stage === 'failed' && (
        <ActionButton label="Back to amount" variant="outlined" onPress={() => flow.edit()} />
      )}
      <ActionButton
        label={state.stage === 'completed' ? 'Done' : 'Close'}
        variant="outlined"
        onPress={() => onClearIntent?.()}
      />
    </ScrollView>
  );
}

const makeStyles = (theme: MetevoTheme) => ({
  canvas: {
    width: '100%' as const,
    gap: layout.rowGap,
  },
  header: {
    gap: layout.rowGap / 2,
  },
  title: {
    ...theme.typography.title,
    color: theme.voiceStates.idle.ink,
  },
  body: theme.typography.body,
  caption: theme.typography.caption,
  notice: {
    ...theme.typography.body,
    fontWeight: '700' as const,
    color: theme.voiceStates.attention.ink,
  },
  amountInput: {
    ...theme.typography.body,
    minHeight: scale(metevoDesignTokens.layout.actionHeight),
    paddingHorizontal: scale(8),
    borderRadius: scale(metevoDesignTokens.layout.cardRadius),
    borderWidth: 1,
    borderColor: theme.colors.controlBorder,
    backgroundColor: theme.colors.background,
    color: theme.colors.text,
  },
  value: {
    ...theme.typography.body,
    fontWeight: '700' as const,
  },
  actions: {
    flexDirection: 'row' as const,
    gap: scale(metevoDesignTokens.layout.pairedActionGap),
  },
});
