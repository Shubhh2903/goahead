import type { MobileTextKey } from "@openbot/i18n/mobile";
import { type Href, router, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { presentFailureSheet } from "@/shared/lib/state-feedback";
import { currentText } from "@/shared/lib/text";

export interface OpenNotice {
  noticeTitle: MobileTextKey;
  noticeBody: MobileTextKey;
}

export type ExactOpenResult = Href | OpenNotice;

function isNotice(result: ExactOpenResult): result is OpenNotice {
  return typeof result === "object" && "noticeTitle" in result;
}

export function useExactOpen(failedTitle: MobileTextKey, failedBody: MobileTextKey) {
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const opens = useRef(0);
  useFocusEffect(
    useCallback(
      () => () => {
        opens.current += 1;
        setOpeningKey(null);
      },
      [],
    ),
  );

  const open = async (key: string, find: () => Promise<ExactOpenResult>) => {
    if (openingKey !== null) return;
    opens.current += 1;
    const order = opens.current;
    const superseded = () => opens.current !== order;
    setOpeningKey(key);
    try {
      const result = await find();
      if (superseded()) return;
      if (isNotice(result)) {
        const { t } = currentText();
        presentFailureSheet({ kind: "warning", title: t(result.noticeTitle), message: t(result.noticeBody) });
      } else router.push(result);
    } catch (cause) {
      if (superseded()) return;
      const text = currentText();
      showFailureAlert(cause, "team", text.t(failedTitle), text.errorMessage(cause, text.t(failedBody)));
    } finally {
      if (!superseded()) setOpeningKey(null);
    }
  };

  return { open, openingKey };
}
