import { CustomerRepository } from '../repositories/customer.repository';
import { AppError } from '../utils/AppError';
import { normalizePhone } from '../utils/normalizePhone';
import { db } from '../database';
import { auditLogs } from '../database/schema';
import { v4 as uuidv4 } from 'uuid';
import { AdReferralService } from './ad-referral.service';

const customerRepository = new CustomerRepository();
const adReferralService = new AdReferralService();

function formatCpf(digits: string): string {
  return digits.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
}

function formatCep(digits: string): string {
  return digits.replace(/(\d{5})(\d{3})/, '$1-$2');
}

export class CustomerService {
  async register(data: any) {
    const formattedCpf = formatCpf(data.cpf);

    const customerExistsByCpf = await customerRepository.findByCpf(formattedCpf);
    if (customerExistsByCpf) {
      throw new AppError('Este CPF já está cadastrado para outro cliente', 400);
    }

    const customerExistsByPhone = await customerRepository.findByPhone(data.phone);
    if (customerExistsByPhone) {
      throw new AppError('Este telefone já está cadastrado para outro cliente', 400);
    }

    const phone = normalizePhone(data.phone);

    // Origem por anúncio (first touch): o contato que chegou por anúncio leva a
    // origem para o cadastro do cliente.
    const originAdReferralId = await adReferralService.findOriginId(phone);

    const formattedData = {
      ...data,
      phone,
      cpf: formattedCpf,
      cep: (data.cep && data.cep !== '00000000') ? formatCep(data.cep) : null,
      originAdReferralId,
    };

    const customer = await customerRepository.create(formattedData);

    if (!customer) {
      throw new AppError('Erro ao cadastrar cliente', 500);
    }

    if (originAdReferralId) {
      try {
        await adReferralService.linkCustomer(phone, (customer as any).id);
      } catch (err: any) {
        console.error('[customer.register] Falha ao ligar origem de anúncio:', err?.message);
      }
    }

    return customer;
  }

  async list(page = 1, limit = 10, search?: string, statusFilter?: string) {
    return customerRepository.list(page, limit, search, statusFilter);
  }

  async getById(id: string) {
    const customer = await customerRepository.findById(id);
    if (!customer) {
      throw new AppError('Cliente não encontrado', 404);
    }
    return customer;
  }

  async update(id: string, data: any) {
    try {
      const customer = await customerRepository.findById(id);
      if (!customer) {
        throw new AppError('Cliente não encontrado', 404);
      }

      if (data.cpf) {
        const formattedCpf = formatCpf(data.cpf);
        const customerExistsByCpf = await customerRepository.findByCpf(formattedCpf, id);
        if (customerExistsByCpf) {
          throw new AppError('Este CPF já está cadastrado para outro cliente', 400);
        }
        data = { ...data, cpf: formattedCpf };
      }

      if (data.phone) {
        const normalizedPhone = normalizePhone(data.phone);
        const customerExistsByPhone = await customerRepository.findByPhone(normalizedPhone, id);
        if (customerExistsByPhone) {
          throw new AppError('Este telefone já está cadastrado para outro cliente', 400);
        }
        data = { ...data, phone: normalizedPhone };
      }

      if (data.cep !== undefined) {
        data = {
          ...data,
          cep: (data.cep && data.cep !== '00000000') ? formatCep(data.cep) : null,
        };
      }

      const result = await customerRepository.update(id, data);
      return result;
    } catch (error: any) {
      if (error instanceof AppError) throw error;
      if (error?.code === 'ER_DUP_ENTRY' || error?.errno === 1062) {
        const msg = error?.message ?? '';
        if (msg.includes('phone')) {
          throw new AppError('Este telefone já está cadastrado para outro cliente', 400);
        }
        if (msg.includes('cpf')) {
          throw new AppError('Este CPF já está cadastrado para outro cliente', 400);
        }
        throw new AppError('Dado duplicado — verifique CPF e telefone', 400);
      }
      throw error;
    }
  }

  async delete(id: string) {
    const customer = await customerRepository.findById(id);
    if (!customer) {
      throw new AppError('Cliente não encontrado', 404);
    }
    await customerRepository.delete(id);
  }

  async uploadPhoto(id: string, userId: string, buffer: Buffer, mimetype: string, originalname: string) {
    const existing = await customerRepository.findById(id);
    if (!existing) throw new AppError('Cliente não encontrado', 404);

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sharp = require('sharp');
    const compressed: Buffer = await sharp(buffer)
      .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();

    await customerRepository.uploadPhoto(id, compressed, 'image/jpeg', compressed.length);

    await db.insert(auditLogs).values({
      id: uuidv4(),
      userId,
      action: 'UPLOAD_CUSTOMER_PHOTO',
      entityType: 'Customer',
      entityId: id,
      oldValue: (existing as any).photoMimetype ? { mimetype: (existing as any).photoMimetype } : null,
      newValue: { filename: originalname, size: compressed.length, mimetype: 'image/jpeg' },
    });
  }

  async getPhoto(id: string) {
    const existing = await customerRepository.findById(id);
    if (!existing) throw new AppError('Cliente não encontrado', 404);

    const photo = await customerRepository.getPhoto(id);
    if (!photo) throw new AppError('Nenhuma foto anexada a este cliente', 404);

    return photo;
  }

  async deletePhoto(id: string, userId: string) {
    const existing = await customerRepository.findById(id);
    if (!existing) throw new AppError('Cliente não encontrado', 404);
    if (!(existing as any).photoMimetype) throw new AppError('Nenhuma foto anexada a este cliente', 404);

    await customerRepository.clearPhoto(id);

    await db.insert(auditLogs).values({
      id: uuidv4(),
      userId,
      action: 'DELETE_CUSTOMER_PHOTO',
      entityType: 'Customer',
      entityId: id,
      oldValue: { mimetype: (existing as any).photoMimetype },
      newValue: null,
    });
  }

  async getMergePreview(primaryId: string, duplicateId: string) {
    if (primaryId === duplicateId) {
      throw new AppError('Não é possível mesclar um cliente com ele mesmo', 400);
    }
    const primary = await customerRepository.findById(primaryId);
    if (!primary) throw new AppError('Cliente principal não encontrado', 404);

    const duplicate = await customerRepository.findById(duplicateId);
    if (!duplicate) throw new AppError('Cliente duplicado não encontrado', 404);

    return customerRepository.countMergeableRecords(duplicateId);
  }

  async setCustomerStatus(id: string, status: 'normal' | 'legal_process' | 'agreement', userId: string) {
    const customer = await customerRepository.findById(id);
    if (!customer) throw new AppError('Cliente não encontrado', 404);

    const oldStatus = (customer as any).customerStatus ?? (customer.inLegalProcess ? 'legal_process' : 'normal');

    const result = await customerRepository.update(id, {
      customerStatus: status,
      // Keep in_legal_process in sync for backward compat until column is dropped
      inLegalProcess: status === 'legal_process',
      legalProcessAt: status !== 'normal' ? new Date() : null,
      legalProcessBy: status !== 'normal' ? userId : null,
    });

    await db.insert(auditLogs).values({
      id: uuidv4(),
      userId,
      action: 'SET_CUSTOMER_STATUS',
      entityType: 'Customer',
      entityId: id,
      oldValue: { customerStatus: oldStatus },
      newValue: { customerStatus: status },
    });

    return result;
  }

  async toggleLegalProcess(id: string, inLegalProcess: boolean, userId: string) {
    return this.setCustomerStatus(id, inLegalProcess ? 'legal_process' : 'normal', userId);
  }

  async mergeCustomers(primaryId: string, duplicateId: string, mergedData: any, userId: string) {
    if (primaryId === duplicateId) {
      throw new AppError('Não é possível mesclar um cliente com ele mesmo', 400);
    }

    const primary = await customerRepository.findById(primaryId);
    if (!primary) throw new AppError('Cliente principal não encontrado', 404);

    const duplicate = await customerRepository.findById(duplicateId);
    if (!duplicate) throw new AppError('Cliente duplicado não encontrado', 404);

    const counts = await customerRepository.countMergeableRecords(duplicateId);

    // phone comes from customer record already normalized; pass it through
    await customerRepository.mergeCustomers(primaryId, duplicateId, mergedData);

    await db.insert(auditLogs).values({
      id: uuidv4(),
      userId,
      action: 'MERGE_CUSTOMERS',
      entityType: 'Customer',
      entityId: primaryId,
      oldValue: { duplicateId, duplicateName: duplicate.name },
      newValue: mergedData,
    });

    return {
      primaryId,
      installments: counts.installments,
      sales: counts.sales,
      messages: counts.messages,
    };
  }
}
