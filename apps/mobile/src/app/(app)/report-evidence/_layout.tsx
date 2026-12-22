import { Stack } from "expo-router/stack";
import { useCSSVariable } from "uniwind";
import { sheetStackOptions } from "@/shared/components/sheet-page-stack";
import { useText } from "@/shared/lib/text";

export default function ReportEvidenceLayout() {
  const { t } = useText();
  const background = String(useCSSVariable("--openbot-bg-sheet"));
  return (
    <Stack screenOptions={sheetStackOptions(background)}>
      <Stack.Screen name="index" options={{ title: t("mobile.chat.evidence.title") }} />
      <Stack.Screen name="passage" options={{ title: t("mobile.chat.evidence.passageTitle") }} />
      <Stack.Screen name="correction" options={{ title: t("mobile.chat.evidence.correctionTitle") }} />
    </Stack>
  );
}
