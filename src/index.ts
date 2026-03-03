import express, { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';

const app = express();
const prisma = new PrismaClient();

app.use(express.json());

app.get('/', (req: Request, res: Response) => {
  res.send('Bitespeed Identity Reconciliation API is running!');
});

app.post('/identify', async (req: Request, res: Response) => {
  const { email, phoneNumber } = req.body;

  if (!email && !phoneNumber) {
    return res.status(400).json({ error: "Email or phoneNumber is required" });
  }

  try {
    // 1. Find any existing contacts that match the email OR phone number
    const matchingContacts = await prisma.contact.findMany({
      where: {
        OR: [
          { email: email ? email : undefined },
          { phoneNumber: phoneNumber ? String(phoneNumber) : undefined }
        ]
      },
      orderBy: { createdAt: 'asc' } // Sort by oldest first
    });

    // 2. SCENARIO A: Brand new customer
    if (matchingContacts.length === 0) {
      const newContact = await prisma.contact.create({
        data: {
          email: email || null,
          phoneNumber: phoneNumber ? String(phoneNumber) : null,
          linkPrecedence: "primary"
        }
      });

      return res.status(200).json({
        contact: {
          primaryContatctId: newContact.id,
          emails: newContact.email ? [newContact.email] : [],
          phoneNumbers: newContact.phoneNumber ? [newContact.phoneNumber] : [],
          secondaryContactIds: []
        }
      });
    }

    // 3. SCENARIO B & C: Matches found. Let's find the entire "family" of linked contacts.
    // First, find all primary IDs associated with our matches
    const primaryIds = new Set(
      matchingContacts.map(c => c.linkPrecedence === 'primary' ? c.id : (c.linkedId || c.id))
    );

    // Fetch all contacts that belong to these primary IDs
    const allLinkedContacts = await prisma.contact.findMany({
      where: {
        OR: [
          { id: { in: Array.from(primaryIds) } },
          { linkedId: { in: Array.from(primaryIds) } }
        ]
      },
      orderBy: { createdAt: 'asc' }
    });

    // The oldest one is our definitive Primary Contact
    const primaryContact = allLinkedContacts[0];

    // SCENARIO C (Merging): If we found multiple primary contacts, demote the newer ones to secondary
    const otherPrimaries = allLinkedContacts.filter(
      c => c.id !== primaryContact.id && c.linkPrecedence === 'primary'
    );

    for (const contact of otherPrimaries) {
      await prisma.contact.update({
        where: { id: contact.id },
        data: {
          linkPrecedence: 'secondary',
          linkedId: primaryContact.id
        }
      });
    }

    // SCENARIO B: Check if the incoming request has NEW info we need to save as a secondary contact
    const existingEmails = new Set(allLinkedContacts.map(c => c.email).filter(Boolean));
    const existingPhones = new Set(allLinkedContacts.map(c => c.phoneNumber).filter(Boolean));

    const isNewEmail = email && !existingEmails.has(email);
    const isNewPhone = phoneNumber && !existingPhones.has(String(phoneNumber));

    if (isNewEmail || isNewPhone) {
      await prisma.contact.create({
        data: {
          email: email || null,
          phoneNumber: phoneNumber ? String(phoneNumber) : null,
          linkedId: primaryContact.id,
          linkPrecedence: 'secondary'
        }
      });
    }

    // 4. Fetch the final, updated list of all related contacts to build the response
    const finalContacts = await prisma.contact.findMany({
      where: {
        OR: [
          { id: primaryContact.id },
          { linkedId: primaryContact.id }
        ]
      },
      orderBy: { createdAt: 'asc' }
    });

    // Format the arrays, removing duplicates and ensuring primary info is first
    const emails = Array.from(new Set(finalContacts.map(c => c.email).filter(Boolean)));
    const phoneNumbers = Array.from(new Set(finalContacts.map(c => c.phoneNumber).filter(Boolean)));
    const secondaryContactIds = finalContacts.filter(c => c.id !== primaryContact.id).map(c => c.id);

    // 5. Send the exact response format Bitespeed asked for
    return res.status(200).json({
      contact: {
        primaryContatctId: primaryContact.id,
        emails,
        phoneNumbers,
        secondaryContactIds
      }
    });

  } catch (error) {
    console.error("Error identifying contact:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});