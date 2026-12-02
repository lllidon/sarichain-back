import { BadRequestException } from '@nestjs/common';
import { TIME_ZONE } from './weekly-basket.constants';
import { WeeklySubscriptionInput } from './weekly-basket.types';


function localDateParts(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day) };
}

export function localDateString(date: Date) {
  const { year, month, day } = localDateParts(date);
  return [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
}

export function localWeekday(dateString: string) {
  const day = new Date(dateString + 'T00:00:00.000Z').getUTCDay();
  return day === 0 ? 7 : day;
}

export function zonedDateTime(dateString: string, time: string) {
  const [year, month, day] = dateString.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute);
  let result = new Date(targetUtc);
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(result);
    const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
    const representedAsUtc = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second);
    result = new Date(targetUtc - (representedAsUtc - result.getTime()));
  }
  return result;
}

export function validateSchedule(input: WeeklySubscriptionInput) {
  if (!['daily', 'weekly', 'twice_weekly'].includes(input.frequency)) {
    throw new BadRequestException('تناوب اشتراک معتبر نیست.');
  }
  const uniqueDays = [...new Set(input.weekdays)];
  if (input.frequency === 'daily' && uniqueDays.length !== 0) {
    throw new BadRequestException('برای برنامه روزانه نیازی به انتخاب روزهای هفته نیست.');
  }
  if (input.frequency === 'weekly' && uniqueDays.length !== 1) {
    throw new BadRequestException('برای برنامه هفتگی دقیقاً یک روز انتخاب کنید.');
  }
  if (input.frequency === 'twice_weekly' && uniqueDays.length !== 2) {
    throw new BadRequestException('برای برنامه دوبار در هفته دقیقاً دو روز انتخاب کنید.');
  }
  if (uniqueDays.some(day => !Number.isInteger(day) || day < 1 || day > 7)) {
    throw new BadRequestException('روزهای هفته معتبر نیستند.');
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.deliveryTime)) {
    throw new BadRequestException('ساعت تحویل معتبر نیست.');
  }
  const [hour, minute] = input.deliveryTime.split(':').map(Number);
  const selectedMinutes = hour * 60 + minute;
  const slotRanges = { morning: [540, 720], afternoon: [720, 900], evening: [900, 1080] } as const;
  const range = slotRanges[input.deliverySlot];
  if (range && (selectedMinutes < range[0] || selectedMinutes >= range[1])) {
    throw new BadRequestException('ساعت انتخاب‌شده با بازه تحویل هماهنگ نیست.');
  }
  if (!input.addressId?.trim()) throw new BadRequestException('نشانی تحویل را انتخاب کنید.');
  if (!['economy', 'standard', 'express', 'urgent'].includes(input.deliveryMethod)) {
    throw new BadRequestException('روش ارسال معتبر نیست.');
  }
  if (!['morning', 'afternoon', 'evening'].includes(input.deliverySlot)) {
    throw new BadRequestException('بازه تحویل معتبر نیست.');
  }
  return { ...input, weekdays: uniqueDays.sort((a, b) => a - b) };
}
