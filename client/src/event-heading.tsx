import { H2 } from 'tamagui';
import { eventPalette } from './tamagui.config';

export function EventHeading({ title }: { title: string }) {
  return (
    <H2
      unstyled
      className="event-title"
      color={eventPalette.text}
      fontSize={21}
      fontWeight="700"
      lineHeight={28}
      margin={0}
    >
      {title}
    </H2>
  );
}
