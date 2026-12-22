import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import { useEffect } from "react";
import { View, type ViewStyle } from "react-native";
import { ChatGlassButton } from "@/features/chat/components/chat-glass-icon-button";
import { type ReportReference, useReportEvidence } from "@/features/evidence/model/use-report-evidence";
import { useFontScale } from "@/shared/lib/font-scale";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { useLiquidGlass } from "@/shared/lib/use-liquid-glass";
import { ListChecks } from "@/shared/ui/icons";

const ENTRY_HEIGHT = 48;
const ENTRY_GAP = 16;

export function ReportEvidenceEntry({
  serverId,
  attachmentId,
  name,
  bottom,
  fallbackBackground,
  onHeight,
}: ReportReference & {
  name: string;
  bottom: number;
  fallbackBackground: ViewStyle["backgroundColor"];
  onHeight: (height: number) => void;
}) {
  const { t, format } = useText();
  const foreground = useThemeColor("foreground");
  const liquidGlass = useLiquidGlass();
  const height = Math.round(ENTRY_HEIGHT * Math.max(1, useFontScale()));
  const count = useReportEvidence({ serverId, attachmentId }).data?.claims.length ?? 0;
  const reserved = count > 0 ? height + ENTRY_GAP : 0;
  useEffect(() => {
    onHeight(reserved);
    return () => onHeight(0);
  }, [onHeight, reserved]);
  if (count === 0) return null;
  const label = t("mobile.chat.evidence.review");
  return (
    <View
      className="absolute inset-x-0 z-20 flex-row items-center justify-center px-4"
      pointerEvents="box-none"
      style={{ bottom }}
    >
      <ChatGlassButton
        accessibilityLabel={`${label}, ${t("mobile.chat.evidence.claimCount", { count })}`}
        className="flex-1 flex-row items-center justify-center gap-2 px-5"
        fallbackBackground={fallbackBackground}
        height={height}
        liquidGlassAvailable={liquidGlass}
        onPress={() => {
          void haptics.impact("soft");
          router.push({ pathname: "/report-evidence", params: { serverId, attachmentId, name } });
        }}
      >
        <ListChecks size={18} color={String(foreground)} />
        <Typography.Paragraph type="body-sm" weight="semibold" className="shrink" numberOfLines={1}>
          {label}
        </Typography.Paragraph>
        <Typography.Paragraph type="body-sm" className="text-muted">
          {format.number(count)}
        </Typography.Paragraph>
      </ChatGlassButton>
    </View>
  );
}
