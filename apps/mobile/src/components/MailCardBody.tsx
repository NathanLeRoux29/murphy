import type { MailCard, MailPerson } from '@murphy/shared';
import { Fragment, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  mailWhenLong,
  mailWhenShort,
  othersLine,
  peopleLine,
  SHOWN_LISTED_MAILS,
} from '../format/mailCard';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Icon } from './Icon';
import { ChevronRight, Reply } from './icons';

/** How many lines of a draft's text show before « Lire tout »; once saved, fewer still. */
const DRAFT_LINES = 3;
const SAVED_DRAFT_LINES = 2;

/** The height the text of a mail to send scrolls in (the maquette's frame). */
const TEXT_FRAME_HEIGHT = 196;

export interface MailCardBodyProps {
  /** Prefixes the test ids: `<testID>-mail-to`, `<testID>-mail-text`, `<testID>-mail-row-1`… */
  testID: string;
  card: MailCard;
  /** The server's title of the card: what a tidying does, « Archiver 3 mails ». */
  title: string;
  /** A draft saved in Gmail: its text on two lines, without its thread nor « Lire tout ». */
  saved?: boolean;
  /** « Now », for the dates of the mails a tidying lists. */
  now?: Date;
}

/**
 * The body of a card of Gmail in `ActionCard` (maquette de Gmail, sections 3 à 5): a draft or a
 * mail to send — its thread, À and Cc with each person's name and address, the subject, the text
 * (three lines of a draft until « Lire tout », the whole text of a mail to send in a frame that
 * scrolls) —, or the mails a tidying acts on, five until « Lire tout ». Everything in it comes
 * from mails or from the model: plain text.
 */
export function MailCardBody({
  testID,
  card,
  title,
  saved = false,
  now = new Date(),
}: MailCardBodyProps) {
  if (card.kind === 'organize') {
    return <ListedMails testID={testID} mails={card.mails} title={title} now={now} />;
  }
  return (
    <>
      {card.thread !== undefined && !saved && (
        <View testID={`${testID}-mail-thread`} style={styles.thread}>
          <Icon icon={Reply} size={iconSize.step} color={colors.accent} />
          <Text style={styles.threadText}>
            {card.kind === 'draft'
              ? `Réponse dans le fil « ${card.thread.subject} »`
              : `Dans le fil « ${card.thread.subject} » · ${String(card.thread.count)} ${
                  card.thread.count > 1 ? 'mails' : 'mail'
                }`}
          </Text>
        </View>
      )}
      <View style={styles.fields}>
        <Field testID={`${testID}-mail-to`} name="À" label={peopleLine(card.to)}>
          <People people={card.to} />
        </Field>
        {card.cc.length > 0 && (
          <Field testID={`${testID}-mail-cc`} name="Cc" label={peopleLine(card.cc)}>
            <People people={card.cc} />
          </Field>
        )}
        <Field
          testID={`${testID}-mail-subject`}
          name="Objet"
          label={card.subject === '' ? '(sans objet)' : card.subject}
        >
          <Text style={styles.value}>{card.subject === '' ? '(sans objet)' : card.subject}</Text>
        </Field>
      </View>
      {card.kind === 'draft' ? (
        <DraftText testID={testID} text={card.body} saved={saved} />
      ) : (
        <ScrollView
          testID={`${testID}-mail-scroll`}
          style={[styles.frame, styles.scrolled]}
          // The card sits in the list of the conversation, which scrolls too.
          nestedScrollEnabled
          showsVerticalScrollIndicator
        >
          <Text testID={`${testID}-mail-text`} style={styles.text}>
            {card.body}
          </Text>
        </ScrollView>
      )}
    </>
  );
}

/** A line of the mail, read as one: « À : Claire, claire@example.com ». */
function Field({
  testID,
  name,
  label,
  children,
}: {
  testID: string;
  name: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <View testID={testID} accessible accessibilityLabel={`${name} : ${label}`} style={styles.field}>
      <Text style={styles.key}>{name}</Text>
      <View style={styles.fieldValue}>{children}</View>
    </View>
  );
}

/** People, each with their name in bold and their address beside it, or their address alone. */
function People({ people }: { people: readonly MailPerson[] }) {
  return (
    <Text style={styles.value}>
      {people.map(({ name, address }, index) => (
        <Fragment key={`${address}-${String(index)}`}>
          {index > 0 && ', '}
          {name !== undefined && (
            <>
              <Text style={styles.name}>{name}</Text>{' '}
            </>
          )}
          <Text style={name === undefined ? styles.value : styles.address}>{address}</Text>
        </Fragment>
      ))}
    </Text>
  );
}

/** « Lire tout » or « Réduire », as `ActionBody` writes them. */
function MoreButton({
  testID,
  open,
  onToggle,
}: {
  testID: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={open ? 'Réduire' : 'Lire tout'}
      style={styles.more}
      onPress={onToggle}
    >
      {open ? (
        <Text style={styles.moreText}>Réduire</Text>
      ) : (
        <View style={styles.moreRow}>
          <Text style={styles.moreText}>Lire tout</Text>
          <Icon icon={ChevronRight} size={iconSize.small} color={colors.accent} />
        </View>
      )}
    </Pressable>
  );
}

/** The text of a draft: its start, then all of it with « Lire tout ». */
function DraftText({ testID, text, saved }: { testID: string; text: string; saved: boolean }) {
  const [open, setOpen] = useState(false);
  const lines = saved ? SAVED_DRAFT_LINES : open ? undefined : DRAFT_LINES;
  return (
    <>
      <View style={styles.frame}>
        <Text
          testID={`${testID}-mail-text`}
          style={styles.text}
          {...(lines !== undefined && { numberOfLines: lines })}
        >
          {text}
        </Text>
      </View>
      {!saved && (
        <MoreButton
          testID={`${testID}-mail-more`}
          open={open}
          onToggle={() => {
            setOpen(!open);
          }}
        />
      )}
    </>
  );
}

/** The mails a tidying acts on: who sent each, when, its subject; five until « Lire tout ». */
function ListedMails({
  testID,
  mails,
  title,
  now,
}: {
  testID: string;
  mails: Extract<MailCard, { kind: 'organize' }>['mails'];
  title: string;
  now: Date;
}) {
  const [open, setOpen] = useState(false);
  const shown = open ? mails : mails.slice(0, SHOWN_LISTED_MAILS);
  const others = mails.length - SHOWN_LISTED_MAILS;
  return (
    <>
      {/* Said by the heading of the card, which names it. */}
      <Text
        testID={`${testID}-mail-title`}
        style={styles.title}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {title}
      </Text>
      <View style={styles.rows}>
        {shown.map((mail, index) => {
          const short = mailWhenShort(mail.date, now);
          const long = mailWhenLong(mail.date, now);
          return (
            <View
              // The mails of a card never change: their place is their key.
              key={index}
              testID={`${testID}-mail-row-${String(index + 1)}`}
              accessible
              accessibilityLabel={`${mail.from}${long === '' ? '' : `, ${long}`} : ${mail.subject}`}
              style={[styles.row, index > 0 && styles.rowAfter]}
            >
              <View style={styles.rowLine}>
                <Text style={styles.from} numberOfLines={1}>
                  {mail.from}
                </Text>
                {short !== '' && <Text style={styles.when}>{short}</Text>}
              </View>
              <Text style={styles.subject} numberOfLines={1}>
                {mail.subject}
              </Text>
            </View>
          );
        })}
      </View>
      {others > 0 && (
        <>
          {!open && (
            <Text testID={`${testID}-mail-others`} style={styles.others}>
              {othersLine(others)}
            </Text>
          )}
          <MoreButton
            testID={`${testID}-mail-more`}
            open={open}
            onToggle={() => {
              setOpen(!open);
            }}
          />
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  thread: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] + 2 },
  threadText: {
    flexShrink: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  fields: { gap: spacing[1] },
  field: { flexDirection: 'row', gap: spacing[2] },
  /** « À », « Cc », « Objet »: a column of their own, as in the maquette. */
  key: {
    width: MIN_TOUCH,
    paddingTop: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  fieldValue: { flex: 1, minWidth: 0 },
  value: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.caption + 1 },
  name: { color: colors.textStrong, fontFamily: fontFamily.semiBold },
  address: { color: colors.textSecondary, fontSize: fontSize.caption },
  /** The text of a mail, in its frame. */
  frame: {
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.control,
    backgroundColor: colors.background,
  },
  scrolled: { maxHeight: TEXT_FRAME_HEIGHT },
  text: {
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption + 1,
    lineHeight: 21,
  },
  more: { alignSelf: 'flex-start', minHeight: MIN_TOUCH, justifyContent: 'center' },
  moreText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  moreRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  title: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  rows: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.control,
    backgroundColor: colors.background,
  },
  row: { paddingHorizontal: spacing[2] + 2, paddingVertical: spacing[1] + 3 },
  rowAfter: { borderTopWidth: 1, borderTopColor: colors.border },
  rowLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing[2] },
  from: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption + 1,
  },
  when: {
    marginLeft: 'auto',
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  subject: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  others: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
});
