import { useCountdownSeconds } from '@c3/web-data-access/query-client';
import { m } from '@c3/web-i18n';
import { Banner } from '@c3/web-ui/banner';
import { ClockIcon } from '@c3/web-ui/icon';

interface RateLimitNoticeProps {
  readonly retryAt: number;
}

export default function RateLimitNotice({ retryAt }: RateLimitNoticeProps) {
  const seconds = useCountdownSeconds(retryAt);

  return (
    <Banner aria-atomic="true">
      <ClockIcon />
      {seconds > 0
        ? m.rate_limit_banner_countdown({ seconds: String(seconds) })
        : m.rate_limit_banner_retrying()}
    </Banner>
  );
}
