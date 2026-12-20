import type { MailCardMail, MailCardResult } from '@murphy/shared';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { openWebLink } from '../format/links';
import { mailLabel, mailListHeading, mailWhenShort } from '../format/mailCard';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { HIDDEN } from './common';
import { Icon } from './Icon';
import { ExternalLink, Paperclip } from './icons';

export interface MailCardsProps {
  /** The cards of the mails Murphy showed (`gmail_show`), in the order of the tool calls. */
  cards: readonly MailCardResult[];
  /** « Now », for the dates of the mails; injected by the tests. */
  now?: Date;
}

/**
 * Opens a mail in Gmail by its link (`https://mail.google.com/…`): the Gmail app takes it when it
 * is installed, the browser otherwise — Android chooses. Nothing to say if neither opens it.
 */
function openInGmail(url: string): void {
  openWebLink(url);
}

/**
 * The cards of the mails Murphy speaks of, under his reply (maquette de Gmail, section 2): one
 * mail is a card — sender, date, subject, a paperclip for an attachment, Murphy's one-line
 * summary, « Ouvrir dans Gmail » —, several are a list, one line each, the unread ones with a
 * violet dot; touching a line opens the mail in Gmail. They take the place of the tool bubble they
 * come with, like the cards of the lists.
 */
export const MailCards = memo(function MailCards({ cards, now = new Date() }: MailCardsProps) {
  if (cards.length === 0) return null;
  return (
    <View testID="mail-cards">
      {cards.map((card, index) => {
        const number = String(index + 1);
        // The cards are only ever added at the end: their place is their key.
        const [only] = card.mails;
        return card.mails.length === 1 && only !== undefined ? (
          <MailCard key={index} testID={`mail-card-${number}`} mail={only} now={now} />
        ) : (
          <MailList key={index} testID={`mail-list-${number}`} mails={card.mails} now={now} />
        );
      })}
    </View>
  );
});

/** The first line of a mail: its sender, and its date on the right. */
function SenderLine({ mail, now }: { mail: MailCardMail; now: Date }) {
  const when = mailWhenShort(mail.date, now);
  return (
    <View style={styles.senderLine}>
      <Text style={styles.from} numberOfLines={1}>
        {mail.from}
      </Text>
      {when !== '' && <Text style={styles.when}>{when}</Text>}
    </View>
  );
}

/** The subject of a mail on one line, and the paperclip of its attachment. */
function SubjectLine({ testID, mail }: { testID: string; mail: MailCardMail }) {
  return (
    <View style={styles.subjectLine}>
      <Text style={styles.subject} numberOfLines={1}>
        {mail.subject === '' ? '(sans objet)' : mail.subject}
      </Text>
      {mail.attachment && (
        <Icon
          testID={`${testID}-attachment`}
          icon={Paperclip}
          size={iconSize.step}
          color={colors.textSecondary}
        />
      )}
    </View>
  );
}

/** One mail: a card, read as one, and its « Ouvrir dans Gmail ». */
function MailCard({ testID, mail, now }: { testID: string; mail: MailCardMail; now: Date }) {
  const subject = mail.subject === '' ? '(sans objet)' : mail.subject;
  return (
    <View testID={testID} style={styles.card}>
      <View testID={`${testID}-content`} accessible accessibilityLabel={mailLabel(mail, now)}>
        <SenderLine mail={mail} now={now} />
        <SubjectLine testID={testID} mail={mail} />
        <Text style={styles.summary} numberOfLines={1}>
          {mail.summary}
        </Text>
      </View>
      <Pressable
        testID={`${testID}-open`}
        accessibilityRole="link"
        accessibilityLabel={`Ouvrir dans Gmail : ${subject}`}
        style={styles.open}
        onPress={() => {
          openInGmail(mail.url);
        }}
      >
        <Text style={styles.openText}>Ouvrir dans Gmail</Text>
        <Icon icon={ExternalLink} size={iconSize.step} color={colors.accent} />
      </Pressable>
    </View>
  );
}

/** Several mails: a list, its heading, a line each that opens the mail in Gmail. */
function MailList({
  testID,
  mails,
  now,
}: {
  testID: string;
  mails: readonly MailCardMail[];
  now: Date;
}) {
  return (
    <View testID={testID} style={styles.list}>
      <Text style={styles.listHeading} accessibilityRole="header">
        {mailListHeading(mails)}
      </Text>
      {mails.map((mail, index) => {
        const rowID = `${testID}-row-${String(index + 1)}`;
        return (
          <Pressable
            key={mail.id}
            testID={rowID}
            accessibilityRole="link"
            accessibilityLabel={mailLabel(mail, now, mail.unread ? 'Non lu. ' : '')}
            accessibilityHint="Ouvre le mail dans Gmail"
            style={styles.row}
            onPress={() => {
              openInGmail(mail.url);
            }}
          >
            <View style={styles.dotSlot} {...HIDDEN}>
              {mail.unread && (
                <View testID={`${testID}-unread-${String(index + 1)}`} style={styles.unread} />
              )}
            </View>
            <View style={styles.rowText}>
              <SenderLine mail={mail} now={now} />
              <SubjectLine testID={rowID} mail={mail} />
              <Text style={styles.summary} numberOfLines={1}>
                {mail.summary}
              </Text>
            </View>
            <Icon icon={ExternalLink} size={iconSize.small} color={colors.textSecondary} />
          </Pressable>
        );
      })}
    </View>
  );
}

/** The cards sit under the reply, out of its cell, like the cards of the lists. */
const styles = StyleSheet.create({
  card: {
    gap: 2,
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
    paddingHorizontal: spacing[3],
    paddingTop: spacing[2] + 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  senderLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing[2] },
  from: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body - 1,
  },
  when: {
    marginLeft: 'auto',
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  subjectLine: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] + 2 },
  subject: {
    flexShrink: 1,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption + 1,
  },
  summary: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  open: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1] + 2,
    minHeight: MIN_TOUCH,
  },
  openText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  list: {
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  listHeading: {
    paddingHorizontal: spacing[3],
    paddingTop: spacing[2] + 2,
    paddingBottom: spacing[1] + 2,
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2] + 2,
    minHeight: 60,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  dotSlot: { width: 8 },
  unread: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  rowText: { flex: 1, minWidth: 0 },
});
