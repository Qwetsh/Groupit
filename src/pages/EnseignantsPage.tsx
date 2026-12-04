// ============================================================
// ENSEIGNANTS PAGE - Refonte complète
// Cards avec drawer profil et historique
// ============================================================

import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useEnseignantStore } from '../stores/enseignantStore';
import { useUIStore } from '../stores/uiStore';
import {
  Search,
  Plus,
  Filter,
  X,
  MoreVertical,
  Edit2,
  Trash2,
  Copy,
  Users,
  Award,
  ChevronDown,
  CalendarClock
} from 'lucide-react';
import { EnseignantProfileDrawer } from '../components/enseignant/EnseignantProfileDrawer';
import { ConfirmModal } from '../components/ui/ConfirmModal';
import { Tooltip } from '../components/ui/Tooltip';
import { useConfirmDelete } from '../hooks/useConfirm';
import { appliquerFiltre, filtreActif, FILTRE_VIDE, type FiltreEnseignants } from '../domain/enseignantFiltre';
import { EnseignantFiltreEditor } from '../components/enseignant/EnseignantFiltreEditor';
import { ImportEdtModal } from '../components/import/ImportEdtModal';
import type { Enseignant } from '../domain/models';
import './EnseignantsPage.css';

// ============================================================
// CONTEXT MENU COMPONENT
// ============================================================

interface ContextMenuProps {
  enseignant: Enseignant;
  onEdit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onClose: () => void;
}

function ContextMenu({ onEdit, onDelete, onDuplicate, onClose }: ContextMenuProps) {
  return (
    <div className="context-menu" onClick={e => e.stopPropagation()}>
      <button className="context-item" onClick={() => { onEdit(); onClose(); }}>
        <Edit2 size={14} />
        Modifier
      </button>
      <button className="context-item" onClick={() => { onDuplicate(); onClose(); }}>
        <Copy size={14} />
        Dupliquer
      </button>
      <div className="context-divider" />
      <button className="context-item danger" onClick={() => { onDelete(); onClose(); }}>
        <Trash2 size={14} />
        Supprimer
      </button>
    </div>
  );
}

// ============================================================
// ENSEIGNANT CARD COMPONENT
// ============================================================

interface EnseignantCardProps {
  enseignant: Enseignant;
  onClick: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
}

// Palette de couleurs par matière (teintes foncées : initiales blanches lisibles, 4,5:1 minimum)
const MATIERE_COLORS: Record<string, { gradient: string; light: string }> = {
  'Français': { gradient: 'linear-gradient(135deg, #2563eb, #1e40af)', light: 'var(--bg-blue-100)' },
  'Mathématiques': { gradient: 'linear-gradient(135deg, #7c3aed, #5b21b6)', light: 'var(--bg-violet-100)' },
  'Histoire-Géographie': { gradient: 'linear-gradient(135deg, #b45309, #92400e)', light: 'var(--bg-amber-100)' },
  'Histoire-Géo': { gradient: 'linear-gradient(135deg, #b45309, #92400e)', light: 'var(--bg-amber-100)' },
  'Anglais': { gradient: 'linear-gradient(135deg, #be185d, #9d174d)', light: 'var(--bg-pink-100)' },
  'Espagnol': { gradient: 'linear-gradient(135deg, #c2410c, #9a3412)', light: 'var(--bg-orange-100)' },
  'Allemand': { gradient: 'linear-gradient(135deg, #475569, #334155)', light: 'var(--border-subtle)' },
  'SVT': { gradient: 'linear-gradient(135deg, #15803d, #166534)', light: 'var(--bg-green-100)' },
  'Physique-Chimie': { gradient: 'linear-gradient(135deg, #0e7490, #155e75)', light: 'var(--bg-cyan-100)' },
  'Technologie': { gradient: 'linear-gradient(135deg, #4f46e5, #3730a3)', light: 'var(--bg-indigo-100)' },
  'EPS': { gradient: 'linear-gradient(135deg, #dc2626, #991b1b)', light: 'var(--bg-red-100)' },
  'Arts Plastiques': { gradient: 'linear-gradient(135deg, #9333ea, #6b21a8)', light: 'var(--bg-purple-100)' },
  'Éducation Musicale': { gradient: 'linear-gradient(135deg, #0f766e, #115e59)', light: 'var(--bg-teal-100)' },
  'Latin': { gradient: 'linear-gradient(135deg, #57534e, #44403c)', light: 'var(--bg-f5f5f4)' },
  'Grec': { gradient: 'linear-gradient(135deg, #57534e, #44403c)', light: 'var(--bg-f5f5f4)' },
};

const DEFAULT_MATIERE_COLOR = { gradient: 'linear-gradient(135deg, #4f46e5, #3730a3)', light: 'var(--bg-indigo-100)' };
const NOT_GEOCODED_COLOR = { gradient: 'linear-gradient(135deg, #dc2626, #991b1b)', light: 'var(--bg-red-100)' };

function getMatiereColor(matiere: string | undefined) {
  if (!matiere) return DEFAULT_MATIERE_COLOR;
  return MATIERE_COLORS[matiere] || DEFAULT_MATIERE_COLOR;
}

function EnseignantCard({ enseignant, onClick, onEdit, onDelete, onDuplicate }: EnseignantCardProps) {
  const [showMenu, setShowMenu] = useState(false);

  const handleMenuClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setShowMenu(!showMenu);
  };

  // Close menu on outside click
  useEffect(() => {
    if (showMenu) {
      const handleClick = () => setShowMenu(false);
      document.addEventListener('click', handleClick);
      return () => document.removeEventListener('click', handleClick);
    }
  }, [showMenu]);

  const isNotGeocoded = !enseignant.adresse || !enseignant.lat || !enseignant.lon;
  const isPP = enseignant.estProfPrincipal;
  const matiereColor = getMatiereColor(enseignant.matierePrincipale);

  // Couleur du cercle : non géocodé (rouge) > matière
  const avatarColor = isNotGeocoded ? NOT_GEOCODED_COLOR : matiereColor;

  return (
    <div className="enseignant-mini-card" onClick={onClick}>
      {/* Bandeau haut coloré par matière */}
      <div
        className="mini-card-banner"
        style={{ background: matiereColor.gradient }}
      />

      {/* Menu button */}
      <div className="mini-card-menu" onClick={handleMenuClick}>
        <MoreVertical size={14} />
      </div>
      {showMenu && (
        <ContextMenu
          enseignant={enseignant}
          onEdit={onEdit}
          onDelete={onDelete}
          onDuplicate={onDuplicate}
          onClose={() => setShowMenu(false)}
        />
      )}

      {/* Badge PP - positionné en haut gauche */}
      {isPP && (
        <span className="mini-pp-badge">
          <Award size={10} />
          PP {enseignant.classePP}
        </span>
      )}

      {/* Avatar centré avec couleur contextuelle */}
      {isNotGeocoded ? (
        <Tooltip content="Non géocodé" position="top">
          <div
            className="mini-avatar"
            style={{ background: avatarColor.gradient }}
          >
            {enseignant.prenom?.[0]}{enseignant.nom[0]}
          </div>
        </Tooltip>
      ) : (
        <div
          className="mini-avatar"
          style={{ background: avatarColor.gradient }}
        >
          {enseignant.prenom?.[0]}{enseignant.nom[0]}
        </div>
      )}

      {/* Nom */}
      <div className="mini-name">
        <span className="prenom">{enseignant.prenom}</span>
        <span className="nom">{enseignant.nom.toUpperCase()}</span>
      </div>

      {/* Matière */}
      {enseignant.matierePrincipale && (
        <span
          className="mini-matiere"
          style={{
            background: matiereColor.light,
          }}
        >
          {enseignant.matierePrincipale}
        </span>
      )}

      {/* Classes en chips */}
      {enseignant.classesEnCharge && enseignant.classesEnCharge.length > 0 && (
        <div className="mini-classes">
          {enseignant.classesEnCharge.slice(0, 4).map((classe, idx) => (
            <span key={idx} className="mini-classe-chip">{classe}</span>
          ))}
          {enseignant.classesEnCharge.length > 4 && (
            <span className="mini-classe-chip more">+{enseignant.classesEnCharge.length - 4}</span>
          )}
        </div>
      )}

      {/* Hover overlay */}
      <div className="mini-hover-overlay">
        <span>Voir profil</span>
      </div>
    </div>
  );
}

// ============================================================
// MAIN PAGE COMPONENT
// ============================================================

export const EnseignantsPage: React.FC = () => {
  // State
  const [searchQuery, setSearchQuery] = useState('');
  const [filtre, setFiltre] = useState<FiltreEnseignants>(FILTRE_VIDE);
  const [showEdtImport, setShowEdtImport] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [selectedEnseignantId, setSelectedEnseignantId] = useState<string | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  // Confirm modal
  const { confirmState, confirmDelete, handleConfirm, handleCancel } = useConfirmDelete();

  // Stores
  const enseignants = useEnseignantStore(s => s.enseignants);
  const loading = useEnseignantStore(s => s.loading);
  const loadEnseignants = useEnseignantStore(s => s.loadEnseignants);
  const deleteEnseignant = useEnseignantStore(s => s.deleteEnseignant);
  const addEnseignant = useEnseignantStore(s => s.addEnseignant);
  const openModal = useUIStore(s => s.openModal);

  // Charger une seule fois à l'ouverture si la liste est vide. Sans ce garde-fou,
  // une base sans enseignant relançait le chargement en boucle (liste vide →
  // rechargement → liste vide…) et la page restait sur « Chargement ».
  const chargementDemande = useRef(false);
  useEffect(() => {
    if (chargementDemande.current) return;
    chargementDemande.current = true;
    if (enseignants.length === 0) loadEnseignants();
  }, [enseignants.length, loadEnseignants]);

  // Filter and search
  const filteredEnseignants = useMemo(() => {
    let data = [...enseignants];

    // Search
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      data = data.filter(e =>
        e.nom.toLowerCase().includes(query) ||
        e.prenom?.toLowerCase().includes(query) ||
        e.matierePrincipale?.toLowerCase().includes(query) ||
        e.classesEnCharge?.some(c => c.toLowerCase().includes(query))
      );
    }

    data = appliquerFiltre(data, filtre);

    // Sort by nom
    return data.sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
  }, [enseignants, searchQuery, filtre]);

  // Get selected enseignant
  const selectedEnseignant = useMemo(() => 
    enseignants.find(e => e.id === selectedEnseignantId),
    [enseignants, selectedEnseignantId]
  );

  // Handlers
  const handleCardClick = useCallback((enseignantId: string) => {
    setSelectedEnseignantId(enseignantId);
    setIsDrawerOpen(true);
  }, []);

  const handleEdit = useCallback((enseignantId: string) => {
    openModal('editEnseignant', { enseignantId });
  }, [openModal]);

  const handleDelete = useCallback(async (enseignant: Enseignant) => {
    const fullName = `${enseignant.prenom} ${enseignant.nom}`;
    const confirmed = await confirmDelete(fullName);
    if (confirmed) {
      await deleteEnseignant(enseignant.id!);
      if (selectedEnseignantId === enseignant.id) {
        setIsDrawerOpen(false);
        setSelectedEnseignantId(null);
      }
    }
  }, [deleteEnseignant, selectedEnseignantId, confirmDelete]);

  const handleDuplicate = useCallback(async (enseignant: Enseignant) => {
    const { id, createdAt, updatedAt, ...data } = enseignant;
    await addEnseignant({
      ...data,
      nom: `${data.nom} (copie)`,
    });
  }, [addEnseignant]);

  const handleCloseDrawer = useCallback(() => {
    setIsDrawerOpen(false);
  }, []);

  const clearFilters = () => setFiltre(FILTRE_VIDE);
  const hasActiveFilters = filtreActif(filtre);

  return (
    <div className="enseignants-page-v2">
      {/* Header */}
      <div className="page-header-v2">
        <div className="header-title">
          <h1>Enseignants</h1>
          <span className="count-badge">{enseignants.length}</span>
        </div>
        <div className="header-actions">
          <button className="btn-secondary-v2" onClick={() => setShowEdtImport(true)} disabled={enseignants.length === 0}
            title={enseignants.length === 0 ? 'Ajoutez d’abord les enseignants' : undefined}>
            <CalendarClock size={16} />
            Importer les emplois du temps
          </button>
          <button className="btn-add" onClick={() => openModal('editEnseignant')}>
            <Plus size={18} />
            Ajouter un enseignant
          </button>
        </div>
      </div>

      {/* Search & Filters */}
      <div className="toolbar-v2">
        <div className="search-box">
          <Search size={18} />
          <input
            type="text"
            placeholder="Rechercher un enseignant..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button className="clear-search" onClick={() => setSearchQuery('')} aria-label="Effacer la recherche">
              <X size={14} />
            </button>
          )}
        </div>

        <button 
          className={`btn-filter ${showFilters ? 'active' : ''} ${hasActiveFilters ? 'has-filters' : ''}`}
          onClick={() => setShowFilters(!showFilters)}
        >
          <Filter size={16} />
          Filtres
          {hasActiveFilters && <span className="filter-dot" />}
          <ChevronDown size={14} className={showFilters ? 'rotate' : ''} />
        </button>
      </div>

      {/* Critères de sélection */}
      {showFilters && (
        <div className="filter-panel-v2">
          <EnseignantFiltreEditor enseignants={enseignants} filtre={filtre} onChange={setFiltre} />
        </div>
      )}

      {/* Results info */}
      {(searchQuery || hasActiveFilters) && (
        <div className="results-info">
          {filteredEnseignants.length} résultat(s) sur {enseignants.length}
        </div>
      )}

      {/* Cards grid */}
      <div className="enseignants-grid-v2">
        {filteredEnseignants.map(enseignant => (
          <EnseignantCard
            key={enseignant.id}
            enseignant={enseignant}
            onClick={() => handleCardClick(enseignant.id!)}
            onEdit={() => handleEdit(enseignant.id!)}
            onDelete={() => handleDelete(enseignant)}
            onDuplicate={() => handleDuplicate(enseignant)}
          />
        ))}
      </div>

      {/* Empty state */}
      {filteredEnseignants.length === 0 && !loading && (
        <div className="empty-state-v2">
          {enseignants.length === 0 ? (
            <>
              <Users size={48} />
              <h3>Aucun enseignant</h3>
              <p>Commencez par ajouter des enseignants pour les gérer</p>
              <button className="btn-add" onClick={() => openModal('editEnseignant')}>
                <Plus size={18} />
                Ajouter un enseignant
              </button>
            </>
          ) : (
            <>
              <Search size={48} />
              <h3>Aucun résultat</h3>
              <p>Aucun enseignant ne correspond à vos critères de recherche</p>
              <button className="btn-clear-filters" onClick={() => { setSearchQuery(''); clearFilters(); }}>
                Réinitialiser la recherche
              </button>
            </>
          )}
        </div>
      )}

      {showEdtImport && <ImportEdtModal onClose={() => setShowEdtImport(false)} />}

      {/* Loading state */}
      {loading && enseignants.length === 0 && (
        <div className="empty-state-v2">
          <div className="loading-spinner" />
          <p>Chargement des enseignants...</p>
        </div>
      )}

      {/* Profile Drawer */}
      {selectedEnseignant && (
        <EnseignantProfileDrawer
          enseignant={selectedEnseignant}
          isOpen={isDrawerOpen}
          onClose={handleCloseDrawer}
          onEdit={() => handleEdit(selectedEnseignant.id!)}
          onDelete={() => handleDelete(selectedEnseignant)}
        />
      )}

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={confirmState.isOpen}
        title={confirmState.title}
        message={confirmState.message}
        variant={confirmState.variant}
        confirmLabel={confirmState.confirmLabel}
        cancelLabel={confirmState.cancelLabel}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />
    </div>
  );
};
